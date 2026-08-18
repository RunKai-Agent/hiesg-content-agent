import { ResponsesProvider } from "./providers/responses.mjs";
import { ChatProvider } from "./providers/chat.mjs";

const PROTOCOL_MAP = {
  responses: ResponsesProvider,
  chat: ChatProvider,
};

export function createProvider(config) {
  const Ctor = PROTOCOL_MAP[config.protocol];
  if (!Ctor) throw new Error(`不支持的协议: ${config.protocol}`);
  return new Ctor(config);
}

export function buildProviders(config) {
  return (config.providers || []).map(createProvider);
}
