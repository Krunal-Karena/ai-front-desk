import { BlockList, isIP } from "node:net";

/**
 * Address ranges the crawler must never connect to: our own machine, private networks,
 * cloud metadata (169.254.169.254), and ranges that are reserved or not routable.
 * Sources: IANA special-purpose address registries (RFC 6890 and updates).
 */
const BLOCKED_IPV4: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, incl. cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, incl. 255.255.255.255 broadcast
];

const BLOCKED_IPV6: Array<[string, number]> = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64: wraps an IPv4 address, which could be internal
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local (the IPv6 "private" range)
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];

const blockList = new BlockList();
for (const [network, prefix] of BLOCKED_IPV4) blockList.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of BLOCKED_IPV6) blockList.addSubnet(network, prefix, "ipv6");

/** `::ffff:127.0.0.1` is IPv4 written as IPv6; returns the IPv4 part, or null. */
function unwrapMappedIpv4(address: string): string | null {
  const match = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (match?.[1]) return match[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex?.[1] && hex[2]) {
    const high = parseInt(hex[1], 16);
    const low = parseInt(hex[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }
  return null;
}

/**
 * True only for a valid IP address on the public internet. Anything we can't parse is
 * treated as not public: when in doubt, don't connect.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 4) return !blockList.check(address, "ipv4");

  const mapped = unwrapMappedIpv4(address);
  if (mapped) return isPublicAddress(mapped);
  if (address.toLowerCase().startsWith("::ffff:")) return false; // unusual spelling: refuse
  return !blockList.check(address, "ipv6");
}
