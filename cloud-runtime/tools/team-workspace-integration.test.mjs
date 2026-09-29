import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const enabled = process.env.TEAM_INTEGRATION_DB === "1";

test("管理员、员工、客户隔离及 Token 额度的真实数据库接口", { skip: !enabled }, async () => {
  if (process.env.PG_DATABASE !== "verify_db" || !String(process.env.PG_HOST || "").startsWith("/tmp/hiesg-verify.")) {
    throw new Error("集成测试只允许使用临时 verify_db 数据库");
  }
  process.env.JWT_SECRET = "team-workspace-local-verification-only";
  process.env.ADMIN_SECRET = "team-admin-local-verification-only";
  const [{ default: express }, { default: bcrypt }, { default: POOL }, auth, staff, account, admin, filing, accounting] = await Promise.all([
    import("express"), import("bcryptjs"), import("../src/db/pool.mjs"),
    import("../src/routes/auth.mjs"), import("../src/routes/staff.mjs"),
    import("../src/routes/account.mjs"), import("../src/routes/admin.mjs"),
    import("../src/routes/filing.mjs"), import("../src/service/accounting-service.mjs"),
  ]);
  const app = express();
  app.use(express.json());
  app.use("/api/auth", auth.default);
  app.use("/api/staff", staff.default);
  app.use("/api/account", account.default);
  app.use("/api/filing", filing.default);
  app.use("/admin", admin.default);
  const server = await new Promise(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const password = "local-verification-password";
  const suffix = crypto.randomBytes(5).toString("hex");
  const request = async (path, { token, adminSecret = false, method = "GET", body } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(adminSecret ? { "x-admin-secret": process.env.ADMIN_SECRET } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() };
  };
  try {
    const hash = await bcrypt.hash(password, 4);
    await POOL.query("INSERT INTO users (username, password_hash, role) VALUES ('wang', $1, 'owner') ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'owner'", [hash]);
    const ownerLogin = await request("/api/auth/login", { method: "POST", body: { username: "wang", password } });
    assert.equal(ownerLogin.status, 200);
    const owner = ownerLogin.body.token;
    const createStaff = async name => {
      const created = await request("/admin/team/staff", { token: owner, adminSecret: true, method: "POST", body: { username: name, password } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const login = await request("/api/auth/login", { method: "POST", body: { username: name, password } });
      assert.equal(login.status, 200);
      return { id: created.body.data.id, token: login.body.token };
    };
    const first = await createStaff(`staff_a_${suffix}`);
    const second = await createStaff(`staff_b_${suffix}`);
    const createClient = async (name, managerUserId) => {
      const created = await request("/admin/team/clients", { token: owner, adminSecret: true, method: "POST", body: { username: name, managerUserId, tokenBudget: 5000, billingLimit: 100, orderLabel: "本地验证" } });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      return created.body.data;
    };
    const clientA = await createClient(`client_a_${suffix}`, first.id);
    const clientB = await createClient(`client_b_${suffix}`, second.id);
    const listA = await request("/api/staff/clients", { token: first.token });
    assert.deepEqual(listA.body.data.map(item => item.id), [clientA.id]);
    assert.equal(JSON.stringify(listA.body).includes("token_budget"), false);
    assert.equal(JSON.stringify(listA.body).includes("total_cost"), false);
    const staffOverview = await request("/api/account/overview", { token: first.token });
    assert.equal(staffOverview.status, 200);
    assert.equal(JSON.stringify(staffOverview.body).includes("token_budget"), false);
    assert.equal((await request("/api/filing/reports", { token: first.token })).status, 403);
    assert.equal((await request(`/api/staff/clients/${clientA.id}/workspace`, { token: second.token, method: "POST" })).status, 403);
    assert.equal((await request("/api/auth/login", { method: "POST", body: { username: clientA.username, password } })).status, 400);
    const enterA = await request(`/api/staff/clients/${clientA.id}/workspace`, { token: first.token, method: "POST" });
    const enterB = await request(`/api/staff/clients/${clientB.id}/workspace`, { token: second.token, method: "POST" });
    assert.equal(enterA.status, 200);
    assert.equal(enterB.status, 200);
    const workspaceA = enterA.body.data.token;
    const workspaceB = enterB.body.data.token;
    assert.equal((await request("/api/account/overview", { token: workspaceA })).status, 403);
    const reportsA = await request("/api/filing/reports", { token: workspaceA });
    const reportsB = await request("/api/filing/reports", { token: workspaceB });
    assert.equal(reportsA.status, 200, JSON.stringify(reportsA.body));
    assert.equal(reportsB.status, 200, JSON.stringify(reportsB.body));
    assert.notEqual(reportsA.body.data[0].id, reportsB.body.data[0].id);
    assert.equal(reportsA.body.data[0].user_id, clientA.id);
    const team = await request("/admin/team", { token: owner, adminSecret: true });
    assert.equal(team.status, 200);
    assert.ok(team.body.data.clients.some(item => item.id === clientA.id && Number(item.token_budget) === 5000));
    const reservation = await accounting.reserveUsageAllowance(clientA.id, 4000);
    await assert.rejects(accounting.reserveUsageAllowance(clientA.id, 1500), error => error.statusCode === 429 && error.code === "TOKEN_BUDGET_EXCEEDED");
    await accounting.releaseUsageReservation(clientA.id, reservation);
    await POOL.query("INSERT INTO usage_logs (user_id, actor_user_id, task_type, provider_id, model, input_tokens, output_tokens, cost) VALUES ($1, $2, 'draft', 'test', 'test', 3000, 1000, 0)", [clientA.id, first.id]);
    await assert.rejects(accounting.reserveUsageAllowance(clientA.id, 1500), error => error.statusCode === 429);
    const moved = await request(`/admin/team/clients/${clientA.id}`, { token: owner, adminSecret: true, method: "PATCH", body: { managerUserId: second.id, accountStatus: "active", tokenBudget: 5000, billingLimit: 100, orderLabel: "已转交" } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await request("/api/filing/reports", { token: workspaceA })).status, 403);
    assert.equal((await request(`/api/staff/clients/${clientA.id}/workspace`, { token: second.token, method: "POST" })).status, 200);
    const legacy = await request("/admin/users", { token: owner, adminSecret: true, method: "POST", body: { username: `legacy_${suffix}`, password } });
    assert.equal(legacy.status, 201);
    const legacyId = legacy.body.data.user.id;
    const legacyReportId = crypto.randomUUID();
    await POOL.query("INSERT INTO reports (id, user_id, name) VALUES ($1, $2, '历史报告')", [legacyReportId, legacyId]);
    const converted = await request(`/admin/team/legacy/${legacyId}/convert`, { token: owner, adminSecret: true, method: "POST", body: { managerUserId: second.id } });
    assert.equal(converted.status, 200);
    const preserved = await POOL.query("SELECT role, manager_user_id, login_enabled FROM users WHERE id = $1", [legacyId]);
    assert.equal(preserved.rows[0].role, "client");
    assert.equal(preserved.rows[0].login_enabled, false);
    assert.equal(Number(preserved.rows[0].manager_user_id), second.id);
    assert.equal((await POOL.query("SELECT COUNT(*)::INT AS count FROM reports WHERE id = $1 AND user_id = $2", [legacyReportId, legacyId])).rows[0].count, 1);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await POOL.end();
  }
});
