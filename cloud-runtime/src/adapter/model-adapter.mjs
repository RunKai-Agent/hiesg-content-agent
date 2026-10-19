import { calculateUsageCharge } from '../service/usage-pricing.mjs';

export class ModelAdapter {
  constructor(config) {
    this.id = config.id;
    this.protocol = config.protocol;
    this.baseUrl = config.baseUrl;
    // Keep the configured model on the adapter so direct provider calls and
    // connection checks still send a model when the caller omits an option.
    this.model = config.model || "";
    this.reasoningEffort = config.reasoningEffort || "";
    this.thinkingMode = config.thinkingMode || "";
    this.pricing = config.pricing || { input: 0, output: 0 };
    this.apiKey = config.apiKey || "";
  }

  async generate(messages, options = {}) {
    throw new Error(`generate not implemented for ${this.id}`);
  }

  async generateImage(prompt, options = {}) {
    throw new Error(`generateImage not implemented for ${this.id}`);
  }

  async editImage(imageBase64, prompt, options = {}) {
    throw new Error(`editImage not implemented for ${this.id}`);
  }

  async testConnection() {
    throw new Error(`testConnection not implemented for ${this.id}`);
  }

  calculateCost(usage) {
    return this.calculateCharge(usage).cost;
  }

  calculateCharge(usage) { return calculateUsageCharge(this.pricing, usage); }
}
