import { API_BASE_PATH } from '@app/contracts';

const URL_PARTS = /^(https?):\/\/(\[[^\]\s]*\]|[^:/\s?#@\\[\]]+)(?::(\d+))?(\/[^\s?#\\]*)?$/i;
const DNS_NAME = /^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+\.?$/;
const NUMERIC_NAME = /(?:^|\.)(?:\d+|0x[0-9a-f]*)\.?$/;

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = `${OCTET}(?:\\.${OCTET}){3}`;
const IPV4_ADDRESS = new RegExp(`^${IPV4}$`);
const IPV6_IPV4_TAIL = new RegExp(`:${IPV4}$`);
const IPV6_GROUP = /^[0-9a-f]{1,4}$/;

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const PRIVATE_IPV4_PREFIX = /^(?:10|172\.(?:1[6-9]|2\d|3[01])|192\.168)\./;
const MAX_PORT = 65_535;

function isIpv6(address: string): boolean {
    const halves = address.replace(IPV6_IPV4_TAIL, ':0:0').split('::');
    const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')));
    if (!groups.every((group) => IPV6_GROUP.test(group))) return false;
    return halves.length === 1 ? groups.length === 8 : halves.length === 2 && groups.length < 8;
}

function isHost(host: string): boolean {
    if (host.startsWith('[')) return isIpv6(host.slice(1, -1));
    return NUMERIC_NAME.test(host) ? IPV4_ADDRESS.test(host) : DNS_NAME.test(host);
}

function isPort(port: string | undefined): boolean {
    return port === undefined || (Number(port) >= 1 && Number(port) <= MAX_PORT);
}

function hasDotSegment(path: string): boolean {
    return path.split('/').some((segment) => /^\.{1,2}$/.test(segment.replace(/%2e/gi, '.')));
}

function isLocalHost(host: string): boolean {
    if (LOOPBACK_HOSTS.includes(host) || host.endsWith('.local')) return true;
    return IPV4_ADDRESS.test(host) && PRIVATE_IPV4_PREFIX.test(host);
}

export function normalizeBaseUrl(baseUrl: string): string {
    const trimmed = typeof baseUrl === 'string' ? baseUrl.trim().replace(/\/+$/, '') : '';
    const [, scheme = '', rawHost = '', port, path = ''] = URL_PARTS.exec(trimmed) ?? [];
    const host = rawHost.toLowerCase();
    if (!isHost(host) || !isPort(port) || hasDotSegment(path)) {
        throw new TypeError(
            'baseUrl must be a valid http(s) URL such as https://api.example.com, without a user name, password, query, fragment or dot segments',
        );
    }
    if (scheme.toLowerCase() === 'http' && !isLocalHost(host)) {
        throw new TypeError(
            'baseUrl must use https: over http the access token and the position of the courier are sent unencrypted. ' +
                'Plain http is allowed only for localhost, private IPv4 addresses and *.local names',
        );
    }
    if (path.endsWith(API_BASE_PATH)) {
        throw new TypeError(`baseUrl must not include the API version: the SDK adds ${API_BASE_PATH} itself`);
    }
    return trimmed;
}
