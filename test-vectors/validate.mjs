#!/usr/bin/env node
// Conformance validator for did:pki test vectors.
// Zero dependencies. Run: node test-vectors/validate.mjs
//
// Enforces the RFC 7517 / RFC 7515 thumbprint invariant that ties the two
// hash representations in every DID Document together, so the spec and its
// reference resolver cannot drift apart:
//
//   1. verificationMethod publicKeyJwk carries `x5t#S256`, never a bare `x5t`.
//   2. `x5t#S256` is base64url (no +/= , no hex) and decodes to exactly 32 bytes.
//   3. That 32-byte digest equals the matching generation's hex `fingerprint`.
//   4. Every generation `fingerprintAlgorithm` is `sha-256`; SHA-1 is forbidden.
//
// It needs no certificates — it checks the vectors are internally consistent,
// which is exactly the class of bug (hex/SHA-1/`x5t`) this guards against.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const errors = [];
let checks = 0;
const fail = (where, msg) => errors.push(`${where}: ${msg}`);

function decodeBase64url(where, value) {
  if (typeof value !== 'string') { fail(where, `x5t#S256 must be a string, got ${typeof value}`); return null; }
  if (!BASE64URL.test(value)) { fail(where, `x5t#S256 "${value}" is not unpadded base64url (contains + / = or other chars)`); return null; }
  const buf = Buffer.from(value, 'base64url');
  // Round-trip guard: base64url is not self-validating, so confirm re-encoding is stable.
  if (buf.toString('base64url') !== value) { fail(where, `x5t#S256 "${value}" is not canonical base64url`); return null; }
  if (buf.length !== 32) { fail(where, `x5t#S256 decodes to ${buf.length} bytes, expected 32 (SHA-256)`); return null; }
  return buf.toString('hex');
}

function checkDidDocument(where, doc) {
  const vms = doc.verificationMethod || [];
  const generations = doc.pkiMetadata?.generations || [];
  const genByKeyId = new Map(generations.map((g) => [String(g.keyId).replace(/^#/, ''), g]));

  for (const vm of vms) {
    const vmWhere = `${where} ${vm.id}`;
    const jwk = vm.publicKeyJwk || {};
    if ('x5t' in jwk) { checks++; fail(vmWhere, 'uses bare `x5t` (RFC 7517 = SHA-1); must be `x5t#S256`'); }
    const thumb = jwk['x5t#S256'];
    if (thumb === undefined) { checks++; fail(vmWhere, 'missing `x5t#S256` member'); continue; }

    checks++;
    const hex = decodeBase64url(vmWhere, thumb);
    if (hex === null) continue;

    const fragment = String(vm.id).split('#')[1];
    const gen = genByKeyId.get(fragment);
    if (!gen) { fail(vmWhere, `no generation with keyId "#${fragment}" to cross-check fingerprint`); continue; }
    if (typeof gen.fingerprint !== 'string' || gen.fingerprint.toLowerCase() !== hex) {
      fail(vmWhere, `x5t#S256 decodes to ${hex} but generation fingerprint is ${gen.fingerprint}`);
    }
  }

  for (const gen of generations) {
    checks++;
    if (gen.fingerprintAlgorithm !== 'sha-256') {
      fail(`${where} generation ${gen.keyId}`, `fingerprintAlgorithm is "${gen.fingerprintAlgorithm}", only "sha-256" is permitted`);
    }
  }
}

const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
if (files.length === 0) { console.error('No .json test-vector files found'); process.exit(1); }

for (const file of files) {
  const path = join(DIR, file);
  const raw = readFileSync(path, 'utf8');

  // Whole-file lexical guards — catch forbidden tokens even outside the shapes above.
  if (/"x5t"\s*:/.test(raw)) fail(file, 'file contains a bare `"x5t":` member; must be `"x5t#S256"`');
  if (/sha-?1\b/i.test(raw)) fail(file, 'file contains a SHA-1 reference; SHA-1 is forbidden in this version');

  let data;
  try { data = JSON.parse(raw); } catch (e) { fail(file, `invalid JSON: ${e.message}`); continue; }

  const vectors = data.vectors || [];
  vectors.forEach((v, i) => {
    if (v.expectedDidDocument) checkDidDocument(`${file} vectors[${i}]`, v.expectedDidDocument);
  });
}

if (errors.length > 0) {
  console.error(`FAIL — ${errors.length} conformance error(s) across ${files.length} vector file(s):\n`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(`PASS — ${checks} thumbprint/algorithm checks across ${files.length} vector file(s): ${files.join(', ')}`);
