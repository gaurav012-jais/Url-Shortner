import { isPrivateIp, isBlockedHostname } from './metadata-fetcher.util';

describe('metadata-fetcher SSRF guards', () => {
  it('blocks private IPv4 and cloud metadata addresses', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('10.0.0.5')).toBe(true);
    expect(isPrivateIp('172.16.5.4')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
    expect(isPrivateIp('169.254.169.254')).toBe(true);
    expect(isPrivateIp('100.64.0.1')).toBe(true);
    expect(isPrivateIp('0.0.0.0')).toBe(true);
  });

  it('blocks IPv6 loopback, bracketed literals, mapped IPv4 hex, and NAT64', () => {
    expect(isPrivateIp('::1')).toBe(true);
    expect(isPrivateIp('[::1]')).toBe(true);
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fe80::1%eth0')).toBe(true);
    expect(isPrivateIp('64:ff9b::127.0.0.1')).toBe(true);
  });

  it('allows public IPv4/IPv6 addresses', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('1.1.1.1')).toBe(false);
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
  });

  it('blocks internal hostnames and suffixes', () => {
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('metadata.google.internal')).toBe(true);
    expect(isBlockedHostname('db.internal')).toBe(true);
    expect(isBlockedHostname('service.local')).toBe(true);
    expect(isBlockedHostname('example.com')).toBe(false);
  });
});
