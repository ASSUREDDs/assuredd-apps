import { describe, expect, it } from 'vitest';

import { normalizeBaseUrl } from './base-url';

describe('normalizeBaseUrl', () => {
    it.each([
        ['https://api.test/', 'https://api.test'],
        ['  https://api.test///  ', 'https://api.test'],
        ['https://api.test:8443', 'https://api.test:8443'],
        ['https://example.com/assuredd', 'https://example.com/assuredd'],
        ['https://[2001:db8::1]:8443', 'https://[2001:db8::1]:8443'],
        ['HTTPS://API.test', 'HTTPS://API.test'],
        ['https://[2001:db8:1:2:3:4:5:6]', 'https://[2001:db8:1:2:3:4:5:6]'],
        ['https://8.8.8.8:65535', 'https://8.8.8.8:65535'],
        ['https://api_1.test.', 'https://api_1.test.'],
        ['https://v1', 'https://v1'],
        ['https://api.test/v1.5/..a', 'https://api.test/v1.5/..a'],
        ['http://localhost:3550/', 'http://localhost:3550'],
    ])('normalizes %j', (baseUrl, expected) => {
        expect(normalizeBaseUrl(baseUrl)).toBe(expected);
    });

    it.each([
        '',
        'api.test',
        'ftp://api.test',
        'https://',
        'https://api.test?x=1',
        'https://api.test#x',
        'https://api.test:port',
        'https://api.test:',
        'https://api.test:0',
        'https://api.test:65536',
        'https://api.test:80:80',
        'https://api.test\\path',
        'https://api.test/some\\path',
        'https://api..test',
        'https://.test',
        'https://%zz',
        'https://<api>',
        'https://api.test\u0000x',
        'https://999.1.1.1',
        'https://1.2.3',
        'https://[]',
        'https://[.]',
        'https://[:::]',
        'https://[::1',
        'https://[1::2::3]',
        'https://[1:2:3:4:5:6:7]',
        'https://[1:2:3:4:5:6:7::8]',
        'https://[12345::]',
        'https://api.test/v1/.',
        'https://api.test/a/../v1',
        'https://api.test/v1/%2E',
        undefined,
    ])('rejects %j: not a valid URL', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl as string)).toThrow(TypeError);
        expect(() => normalizeBaseUrl(baseUrl as string)).toThrow(/valid http\(s\) URL/);
    });

    it.each(['https://api.test/v1', 'https://api.test/v1/', 'http://localhost:3550/v1'])('rejects %j: has the API version', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(/API version/);
    });

    it.each([
        'http://localhost',
        'http://LOCALHOST:3550',
        'http://127.0.0.1:3550',
        'http://[::1]:3550',
        'http://10.0.2.2:3550',
        'http://10.0.0.0',
        'http://10.255.255.255',
        'http://172.16.0.1',
        'http://172.31.255.255',
        'http://192.168.0.1:3550',
        'http://192.168.255.255/assuredd',
        'http://my-mac.local:3550',
        'http://api.my-mac.local',
    ])('allows plain http for the local host %j', (baseUrl) => {
        expect(normalizeBaseUrl(baseUrl)).toBe(baseUrl);
    });

    it.each([
        'http://api.example.com',
        'HTTP://api.example.com',
        'http://8.8.8.8',
        'http://9.255.255.255',
        'http://11.0.0.1',
        'http://100.0.0.1',
        'http://172.15.255.255',
        'http://172.32.0.1',
        'http://192.167.1.1',
        'http://192.169.1.1',
        'http://0.0.0.0:3550',
        'http://[2001:db8::1]',
        'http://[::ffff:8.8.8.8]',
    ])('rejects plain http for the public host %j', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(TypeError);
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(/must use https/);
    });

    it.each([
        'http://localhost.example.com',
        'http://example-localhost',
        'http://127.0.0.1.example.com',
        'http://10.0.0.1.example.com',
        'http://192.168.0.1.example.com',
        'http://my-mac.local.example.com',
        'http://my-maclocal',
        'http://local',
        'http://localhost.',
        'http://example.com/localhost',
    ])('rejects plain http for the look-alike host %j', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(/must use https/);
    });

    it.each([
        'http://010.0.0.1',
        'http://10.0.0.010',
        'http://10.0.0.01',
        'http://10.0.0.256',
        'http://10.0.0.1.2',
        'http://10.1',
        'http://167772161',
        'http://0x0a000001',
        'http://.local',
        'http://localhost%2eexample.com',
        'http://localhost\\.example.com',
        'http://localhost:3550\\example.com',
        'http://localhost:3550:80',
        'http://localhost@example.com',
        'http://localhost:3550@example.com',
        'http://localhost\\@example.com',
    ])('rejects the malformed local address %j', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(/valid http\(s\) URL/);
    });

    it.each([
        'https://courier:secret@api.test',
        'https://courier:sec ret@api.test',
        'https://courier:secret/x@api.test',
        'https://courier:secret#x@api.test',
        'https:/courier:secret@api.test',
        'courier:secret@api.test',
        'https://api.test?key=secret',
        'http://secret.example.com',
        'https://api.test/secret/v1',
    ])('keeps the address %j out of the message', (baseUrl) => {
        expect(() => normalizeBaseUrl(baseUrl)).toThrow(/^(?!.*(secret|sec ret|courier:)).*$/);
    });
});
