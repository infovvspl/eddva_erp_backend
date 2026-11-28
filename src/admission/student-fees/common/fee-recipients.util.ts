export interface RecipientSource {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  guardian_contact?: string | null;
}

export interface Recipient {
  recipient: string;
  channel: 'email' | 'sms';
}

/**
 * Who hears about a student's fees: the guardian first (they are the payer),
 * then the student's own contact — each distinct address/number once.
 */
export function feeRecipients(p: RecipientSource): Recipient[] {
  const seen = new Set<string>();
  const out: Recipient[] = [];
  for (const raw of [p.guardian_contact, p.email, p.phone]) {
    const value = raw?.trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    out.push({ recipient: value, channel: value.includes('@') ? 'email' : 'sms' });
  }
  return out;
}
