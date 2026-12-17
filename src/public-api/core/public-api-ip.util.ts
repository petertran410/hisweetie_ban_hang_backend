import { BlockList, isIP } from 'net';

/** `::ffff:1.2.3.4` (IPv4 nằm trong IPv6) → `1.2.3.4`. */
export function normalizeIp(ip: string | undefined | null): string {
  const value = (ip || '').trim();
  return value.toLowerCase().startsWith('::ffff:') && isIP(value.slice(7)) === 4
    ? value.slice(7)
    : value;
}

/** Hợp lệ khi là IP đơn hoặc CIDR (`203.0.113.0/24`, `2001:db8::/32`). */
export function isValidIpRule(rule: string): boolean {
  const [address, prefix, ...rest] = rule.trim().split('/');
  if (rest.length) return false;
  const family = isIP(address);
  if (!family) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  const bits = Number(prefix);
  return family === 4 ? bits >= 0 && bits <= 32 : bits >= 0 && bits <= 128;
}

/** Danh sách rỗng = cho mọi IP. Quy tắc sai định dạng bị bỏ qua (admin đã validate khi lưu). */
export function isIpAllowed(ip: string, rules: readonly string[]): boolean {
  if (!rules.length) return true;
  const address = normalizeIp(ip);
  const family = isIP(address);
  if (!family) return false;
  const list = new BlockList();
  for (const rule of rules) {
    if (!isValidIpRule(rule)) continue;
    const [ruleAddress, prefix] = rule.trim().split('/');
    const ruleFamily = isIP(ruleAddress) === 4 ? 'ipv4' : 'ipv6';
    if (prefix === undefined) list.addAddress(ruleAddress, ruleFamily);
    else list.addSubnet(ruleAddress, Number(prefix), ruleFamily);
  }
  return list.check(address, family === 4 ? 'ipv4' : 'ipv6');
}
