import { describe, expect, it } from 'vitest';
import {
  allowCheck,
  allowRequest as allowRequestAt,
  isOwnPage,
} from '../src/main/permissions';

const OWN = 'file:///Applications/twin.app/Contents/Resources/app/index.html';
const allowRequest = (p: string, m: readonly string[] | undefined) =>
  allowRequestAt(p, m, OWN, OWN);

describe('画面に許す権限', () => {
  it('マイク（音声だけの media）の要求だけ許す', () => {
    expect(allowRequest('media', ['audio'])).toBe(true);
    expect(allowRequest('media', ['audio', 'audio'])).toBe(true);
  });

  it('カメラを含む要求や、種類の無い要求は断る', () => {
    expect(allowRequest('media', ['video'])).toBe(false);
    expect(allowRequest('media', ['audio', 'video'])).toBe(false);
    expect(allowRequest('media', [])).toBe(false);
    expect(allowRequest('media', undefined)).toBe(false);
  });

  it('media 以外はすべて断る', () => {
    for (const p of [
      'geolocation',
      'notifications',
      'clipboard-read',
      'midi',
      'display-capture',
      'openExternal',
    ])
      expect(allowRequest(p, ['audio'])).toBe(false);
  });

  it('確認（check）も、マイクだけ許す', () => {
    expect(allowCheck('media', 'audio', OWN, OWN)).toBe(true);
    expect(allowCheck('media', 'video', OWN, OWN)).toBe(false);
    expect(allowCheck('media', 'unknown', OWN, OWN)).toBe(false);
    expect(allowCheck('media', undefined, OWN, OWN)).toBe(false);
    expect(allowCheck('geolocation', 'audio', OWN, OWN)).toBe(false);
  });
});

describe('要求元の画面', () => {
  it('配ったアプリでは、自分の index.html（ハッシュと問い合わせは無視）だけ', () => {
    expect(isOwnPage(OWN, OWN)).toBe(true);
    expect(isOwnPage(`${OWN}#/home?x=1`, OWN)).toBe(true);
    expect(isOwnPage('file:///tmp/evil.html', OWN)).toBe(false);
    expect(isOwnPage('https://example.com/', OWN)).toBe(false);
    expect(isOwnPage('', OWN)).toBe(false);
    expect(isOwnPage(undefined, OWN)).toBe(false);
    expect(isOwnPage('not a url', OWN)).toBe(false);
  });

  it('開発では、Vite の開発サーバーの origin だけ', () => {
    const dev = 'http://localhost:5173/';
    expect(isOwnPage('http://localhost:5173/index.html', dev)).toBe(true);
    expect(isOwnPage('http://localhost:5174/', dev)).toBe(false);
    expect(isOwnPage('https://localhost:5173/', dev)).toBe(false);
    expect(isOwnPage('http://evil.example/', dev)).toBe(false);
  });

  it('自分の画面でなければ、マイクでも断る', () => {
    const evil = 'https://example.com/';
    expect(allowRequestAt('media', ['audio'], evil, OWN)).toBe(false);
    expect(allowCheck('media', 'audio', evil, OWN)).toBe(false);
    expect(allowRequestAt('media', ['audio'], undefined, OWN)).toBe(false);
  });
});
