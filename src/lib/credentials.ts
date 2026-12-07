import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { canonical } from "./audit";

// Portable skill credential in the W3C Verifiable Credential / Open Badges 3.0 shape, signed with the college's
// Ed25519 key over canonical (sorted-key) JSON. Demo-grade proof format; a production issuer would use a
// standard cryptosuite (eddsa-rdfc-2022) and publish its DID document.

export interface Credential {
  "@context": string[];
  type: string[];
  issuer: { id: string; type: string; name: string };
  validFrom: string;
  validUntil: string | null;
  credentialSubject: {
    type: string;
    name: string;
    achievement: { type: string; name: string; criteria: { narrative: string }; alignment: { targetName: string; targetFramework: string }[] };
    evidenceCount: number;
    attestations?: { title: string; attesterId: string | null; attestedAt: string | null; note: string | null }[];
  };
  proof?: { type: string; cryptosuite: string; verificationMethod: string; created: string; proofValue: string };
}

export function signCredential(vc: Omit<Credential, "proof">, privatePem: string, keyId: string): Credential {
  const sig = sign(null, Buffer.from(canonical(vc)), createPrivateKey(privatePem));
  return { ...vc, proof: { type: "DataIntegrityProof", cryptosuite: "proofline-ed25519-jcs", verificationMethod: keyId, created: new Date().toISOString(), proofValue: sig.toString("base64url") } };
}

export function verifyCredential(vc: Credential, publicPem: string): boolean {
  if (!vc.proof?.proofValue) return false;
  const { proof, ...rest } = vc;
  try {
    return verify(null, Buffer.from(canonical(rest)), createPublicKey(publicPem), Buffer.from(proof.proofValue, "base64url"));
  } catch {
    return false;
  }
}
