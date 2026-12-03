import { safeEvaluateArithmetic } from '../../utils/promptAndMutations';
import type { RegisteredToolPlugin } from '../types';

function parseDateText(value: string): Date | null {
  const parts = value.trim().split('-');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) return null;
  const [year, month, day] = parts.map(Number);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  const timestamp = Date.UTC(year, month - 1, day);
  const date = new Date(timestamp);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date
    : null;
}

function evaluateDateDaysBetween(expression: string): number | null {
  const prefix = 'days_between(';
  const normalized = expression.trim();
  if (!normalized.toLowerCase().startsWith(prefix) || !normalized.endsWith(')')) return null;
  const args = normalized.slice(prefix.length, -1).split(',').map((arg) => {
    const trimmed = arg.trim();
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    return (first === last && (first === '"' || first === "'"))
      ? trimmed.slice(1, -1)
      : trimmed;
  });
  if (args.length !== 2) return null;
  const start = parseDateText(args[0]);
  const end = parseDateText(args[1]);
  if (!start || !end) return null;
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

function parseDateCall(value: string): Date | null {
  if (!value.startsWith('date(') || !value.endsWith(')')) return null;
  const parts = value.slice(5, -1).split(',').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
  return parseDateText(`${parts[0]}-${String(parts[1]).padStart(2, '0')}-${String(parts[2]).padStart(2, '0')}`);
}

function evaluateDateCallDifference(expression: string): number | null {
  const compact = expression
    .split(' ').join('')
    .split('\n').join('')
    .split('\r').join('')
    .split('\t').join('');
  if (!compact.startsWith('(') || !compact.endsWith(').days')) return null;
  const inner = compact.slice(1, -6);
  const separatorAt = inner.indexOf(')-date(');
  if (separatorAt < 0) return null;
  const later = parseDateCall(inner.slice(0, separatorAt + 1));
  const earlier = parseDateCall(inner.slice(separatorAt + 2));
  if (!later || !earlier) return null;
  return Math.round((later.getTime() - earlier.getTime()) / 86_400_000);
}

function stripLineComments(expression: string): string {
  return expression
    .split('\n')
    .map((line) => line.split('#')[0])
    .join(' ');
}

export const precisionCalculatorPlugin: RegisteredToolPlugin = {
  definition: {
    id: 'precision_calculator',
    name: 'Calculator',
    category: 'Calculation',
    description: 'Evaluate a basic arithmetic expression deterministically.',
    parameterSummary: 'expression: string',
    version: '1.0.0'
  },
  aliases: ['calculator'],
  schema: {
    name: 'precision_calculator',
    description: 'Arithmetic or days_between(YYYY-MM-DD,YYYY-MM-DD); no code or comments.',
    parameters: {
      type: 'OBJECT',
      properties: {
        expression: {
          type: 'STRING',
          description: 'Expression to evaluate.'
        }
      },
      required: ['expression']
    }
  },
  invokeDirect: (args) => {
    const expression = typeof args.expression === 'string' ? args.expression.trim() : '';
    const normalizedExpression = stripLineComments(expression);
    const result = normalizedExpression
      ? evaluateDateDaysBetween(normalizedExpression) ??
        evaluateDateCallDifference(normalizedExpression) ??
        safeEvaluateArithmetic(normalizedExpression)
      : null;
    return {
      pluginId: 'precision_calculator',
      pluginName: 'Calculator',
      inputSummary: expression ? `Expression: ${expression}` : 'No expression provided',
      outputSummary: result === null ? 'Unable to evaluate this expression.' : `Result: ${result}`,
      durationMs: 1
    };
  }
};
