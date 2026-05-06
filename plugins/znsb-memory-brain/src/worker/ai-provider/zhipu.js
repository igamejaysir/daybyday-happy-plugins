'use strict';

const https = require('https');
const http = require('http');
const { AIProvider } = require('./index');
const { createLogger } = require('../../core/logger');
const log = createLogger('zhipu');

const REQUEST_TIMEOUT_MS = 60_000;

class ZhipuProvider extends AIProvider {
  constructor(config) {
    super();
    this.apiKey = config.apiKey || '';
    this.apiBase = (config.apiBase || 'https://open.bigmodel.cn/api/coding/paas/v4').replace(/\/$/, '');
    this.model = config.model || 'glm-5.1';
  }

  _ensureConfig() {
    if (!this.apiKey?.trim()) throw new Error('ZhipuProvider: apiKey is required');
  }

  async chat(prompt, options = {}) {
    this._ensureConfig();
    const messages = [{ role: 'user', content: prompt }];
    const body = JSON.stringify({
      model: this.model,
      messages,
      temperature: options.temperature ?? 0.3,
    });

    const response = await this._request(body);
    return this._parseResponse(response);
  }

  async chatWithTools(prompt, tools, onToolCall, options = {}) {
    this._ensureConfig();
    const messages = [{ role: 'user', content: prompt }];
    const allToolCalls = [];
    const startMs = Date.now();

    while (true) {
      const body = JSON.stringify({
        model: this.model,
        messages,
        tools,
        temperature: options.temperature ?? 0.3,
      });

      const response = await this._request(body);
      const parsed = this._parseResponse(response);

      // 无工具调用 → 返回最终结果
      if (!response.choices?.[0]?.message?.tool_calls?.length) {
        log.info(`Agentic Loop 完成: ${allToolCalls.length} 次工具调用, ${Date.now() - startMs}ms`);
        return { content: parsed.content, toolCalls: allToolCalls, usage: parsed.usage };
      }

      const toolCalls = response.choices[0].message.tool_calls;
      log.info(`本轮 ${toolCalls.length} 个工具调用`);

      // 将 AI 的 tool_calls 消息加入对话历史
      messages.push(response.choices[0].message);

      // 执行每个工具调用并回传结果
      for (const tc of toolCalls) {
        const fnName = tc.function.name;
        let fnArgs;
        try {
          fnArgs = JSON.parse(tc.function.arguments);
        } catch {
          log.warn(`工具调用参数 JSON 解析失败: ${fnName}, raw: ${tc.function.arguments?.slice(0, 100)}`);
          fnArgs = {};
        }

        log.info(`Tool Use: ${fnName}(${JSON.stringify(fnArgs)})`);

        let result;
        try {
          result = await onToolCall({ id: tc.id, function: { name: fnName, arguments: fnArgs } });
        } catch (err) {
          log.warn(`Tool Use 执行失败: ${fnName}, ${err.message}`);
          result = { error: err.message };
        }

        const resultStr = typeof result === 'string' ? result : JSON.stringify(result);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: resultStr,
        });

        allToolCalls.push({ name: fnName, arguments: fnArgs, result: resultStr });
      }
    }
  }

  _parseResponse(response) {
    const choice = response.choices?.[0];
    const content = choice?.message?.content?.trim() || '';
    const usage = {
      inputTokens: response.usage?.prompt_tokens || 0,
      outputTokens: response.usage?.completion_tokens || 0,
    };
    return { content, usage };
  }

  _request(body) {
    return new Promise((resolve, reject) => {
      const url = this.apiBase + '/chat/completions';
      const protocol = url.startsWith('https') ? https : http;
      const options = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
      };

      const req = protocol.request(url, options, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const responseBody = Buffer.concat(chunks).toString('utf-8');
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(responseBody));
            } catch (err) {
              reject(new Error(`API 响应 JSON 解析失败: ${err.message}`));
            }
          } else {
            reject(new Error(`API 返回 ${res.statusCode}: ${responseBody.slice(0, 200)}`));
          }
        });
      });

      req.on('error', reject);
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        req.destroy();
        reject(new Error(`API 请求超时 (${REQUEST_TIMEOUT_MS}ms)`));
      });
      if (body) req.write(body);
      req.end();
    });
  }
}

module.exports = { ZhipuProvider };
