# Wire format

Protocol version: **0** (pre-release, no packets defined yet).

Any change to what the encoder writes must bump the version byte carried in
the handshake and update this file in the same commit (CLAUDE.md → Protocol).

## Conventions (to be filled in with the first codec)

- Endianness: TBD — pick one, never mix
- Realtime packets: binary, < 100 bytes, carry seq + tick
- JSON only for lobby / handshake

## Packet types

None yet.
