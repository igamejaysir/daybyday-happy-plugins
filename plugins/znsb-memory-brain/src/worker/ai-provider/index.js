'use strict';

class AIProvider {
  /**
   * 基础文本对话
   * @param {string} prompt
   * @param {object} [options] - { temperature }
   * @returns {Promise<{ content: string, usage: { inputTokens: number, outputTokens: number } }>}
   */
  async chat(prompt, options) {
    throw new Error('chat() not implemented');
  }

  /**
   * Tool Use 对话（Agentic Loop）
   * @param {string} prompt
   * @param {Array} tools - OpenAI function format 工具定义
   * @param {Function} onToolCall - (toolCall) => Promise<string|object>
   * @param {object} [options] - { temperature }
   * @returns {Promise<{ content: string, toolCalls: Array, usage: { inputTokens: number, outputTokens: number } }>}
   */
  async chatWithTools(prompt, tools, onToolCall, options) {
    throw new Error('chatWithTools() not implemented');
  }
}

/**
 * 创建 AI Provider 实例
 * @param {object} config - agent 配置段
 * @returns {AIProvider}
 */
function createProvider(config) {
  const type = config.provider || 'zhipu';

  switch (type) {
    case 'zhipu': {
      const { ZhipuProvider } = require('./zhipu');
      return new ZhipuProvider(config);
    }
    default:
      throw new Error(`Unknown AI provider: ${type}`);
  }
}

module.exports = { AIProvider, createProvider };
