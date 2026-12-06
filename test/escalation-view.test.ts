import { describe, expect, it } from 'vitest';
import { escalationComment } from '../src/core/prompts';
import { parseEscalation } from '../src/renderer/escalation-view';

describe('parseEscalation', () => {
  it('escalationComment の出力から質問と選択肢を読み戻す（推奨の印は外れる）', () => {
    const body = escalationComment('e-1', 'agent', { question: 'どちらで進めますか？', options: ['A 案', 'B 案', '方針を指示する'], recommended: 2 });
    expect(parseEscalation(body)).toEqual({
      question: 'どちらで進めますか？',
      options: [
        { number: 1, text: 'A 案', recommended: false },
        { number: 2, text: 'B 案', recommended: true },
        { number: 3, text: '方針を指示する', recommended: false },
      ],
    });
  });

  it('要約の段落は質問の一部として残り、その中の番号付きの行は選択肢にしない', () => {
    const body = escalationComment('e-2', 'reviewer', { question: '続けますか？', options: ['続ける', 'やめる'] }, '指摘:\n1. 型が違う\n2. 名前が違う');
    const r = parseEscalation(body);
    expect(r.question).toBe('指摘:\n1. 型が違う\n2. 名前が違う\n\n続けますか？');
    expect(r.options.map((o) => o.text)).toEqual(['続ける', 'やめる']);
  });

  it('選択肢が無ければ質問だけを返す', () => {
    const r = parseEscalation(escalationComment('e-3', 'agent', { question: 'どうしますか？', options: [] }));
    expect(r).toEqual({ question: 'どうしますか？', options: [] });
  });
});
