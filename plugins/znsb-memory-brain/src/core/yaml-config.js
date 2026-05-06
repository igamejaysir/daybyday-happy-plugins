'use strict';

const fs = require('fs');

/**
 * 剥离行内注释，尊重引号内的 # 号
 */
function stripInlineComment(line) {
  let inQuote = false;
  let quoteChar = '';

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (inQuote) {
      if (ch === quoteChar) inQuote = false;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = true;
      quoteChar = ch;
      continue;
    }

    if (ch === '#') {
      if (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') {
        return line.slice(0, i);
      }
    }
  }

  return line;
}

/**
 * 将标量值字符串解析为合适的 JS 类型
 */
function parseValue(val) {
  if (val === undefined || val === null) return '';
  val = val.trim();

  // 带引号的字符串
  if (val.length >= 2) {
    if ((val[0] === '"' && val[val.length - 1] === '"') ||
        (val[0] === "'" && val[val.length - 1] === "'")) {
      return val.slice(1, -1);
    }
  }

  if (val === 'true') return true;
  if (val === 'false') return false;
  if (/^-?\d+$/.test(val)) return parseInt(val, 10);
  if (/^-?\d+\.\d+$/.test(val)) return parseFloat(val);

  return val;
}

/**
 * 前瞻判断子容器是否为数组
 */
function lookAheadIsArray(lines, currentLineNum, currentIndent) {
  for (let i = currentLineNum + 1; i < lines.length; i++) {
    const line = stripInlineComment(lines[i]);
    const trimmed = line.trim();
    if (!trimmed) continue;

    const indent = lines[i].search(/\S/);
    if (indent === -1) continue;
    if (indent <= currentIndent) break;

    return trimmed.startsWith('- ');
  }
  return false;
}

/**
 * 解析 YAML 子集为 JS 对象
 * 支持：键值对、嵌套对象、数组、引号/无引号字符串、数字、布尔、注释
 */
function parseYaml(text) {
  if (!text || typeof text !== 'string') return {};

  const lines = text.split('\n');
  const root = {};
  const stack = [{ obj: root, indent: -1 }];

  for (let lineNum = 0; lineNum < lines.length; lineNum++) {
    const rawLine = lines[lineNum];
    const line = stripInlineComment(rawLine);
    const trimmed = line.trim();

    if (!trimmed) continue;

    const indent = rawLine.search(/\S/);
    if (indent === -1) continue;

    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }

    const parent = stack[stack.length - 1].obj;

    if (trimmed.startsWith('- ')) {
      if (Array.isArray(parent)) {
        parent.push(parseValue(trimmed.slice(2)));
      }
      continue;
    }

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const key = trimmed.slice(0, colonIdx).trim();
    const valueStr = trimmed.slice(colonIdx + 1).trim();

    if (valueStr === '') {
      const isArray = lookAheadIsArray(lines, lineNum, indent);
      const nested = isArray ? [] : {};
      parent[key] = nested;
      stack.push({ obj: nested, indent });
    } else {
      parent[key] = parseValue(valueStr);
    }
  }

  return root;
}

/**
 * 读取并解析 YAML 配置文件，失败返回空对象
 */
function loadYamlConfig(configPath) {
  try {
    return parseYaml(fs.readFileSync(configPath, 'utf-8'));
  } catch {
    return {};
  }
}

/**
 * 为 YAML 输出转义值
 */
function yamlQuote(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (typeof value !== 'string') return String(value);

  if (/^[a-zA-Z0-9@.\/_:-]+$/.test(value) && !/^(true|false|null|yes|no|on|off)$/i.test(value)) {
    return value;
  }

  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

/**
 * 将 JS 对象序列化为 YAML 字符串
 */
function dumpYaml(obj, indent) {
  if (indent === undefined) indent = 0;

  const lines = [];
  const prefix = ' '.repeat(indent);

  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) continue;

    if (Array.isArray(value)) {
      lines.push(`${prefix}${key}:`);
      for (const item of value) {
        lines.push(`${prefix}  - ${yamlQuote(item)}`);
      }
    } else if (typeof value === 'object') {
      const nested = dumpYaml(value, indent + 2);
      if (nested) {
        lines.push(`${prefix}${key}:`);
        lines.push(nested);
      }
    } else {
      lines.push(`${prefix}${key}: ${yamlQuote(value)}`);
    }
  }

  return lines.join('\n');
}

module.exports = { parseYaml, dumpYaml, loadYamlConfig, yamlQuote };
