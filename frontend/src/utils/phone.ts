export interface WhatsAppTemplate {
  id: string;
  label: string;
  buildMessage: (businessName: string, contactPerson?: string | null) => string;
}

export const WHATSAPP_TEMPLATES: WhatsAppTemplate[] = [
  {
    id: "intro",
    label: "Intro & Portfolio",
    buildMessage: (businessName, contactPerson) => {
      const greeting = contactPerson ? `Hi ${contactPerson}` : `Hi`;
      return `${greeting}, this is from ASCII WEB STUDIO. Following up regarding a modern, fast website for ${businessName}. Would love to share a few recent designs when you have 2 minutes.`;
    },
  },
  {
    id: "callback",
    label: "Follow-Up Reminder",
    buildMessage: (businessName, contactPerson) => {
      const greeting = contactPerson ? `Hi ${contactPerson}` : `Hi`;
      return `${greeting}, checking in as discussed for ${businessName} — ASCII WEB STUDIO. Let us know a good time for a quick call today.`;
    },
  },
  {
    id: "proposal",
    label: "Proposal Check-In",
    buildMessage: (businessName, contactPerson) => {
      const greeting = contactPerson ? `Hi ${contactPerson}` : `Hi`;
      return `${greeting}, hope you had a chance to look at the website proposal for ${businessName}. Happy to walk through any questions — ASCII WEB STUDIO.`;
    },
  },
];

export function buildTelLink(phone: string): string {
  const cleaned = phone.replace(/[^\d+]/g, "");
  return `tel:${cleaned}`;
}

export function buildWhatsAppNumber(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  // If 10-digit Indian local number without country code, default to +91
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

export function buildWhatsAppLink(rawPhone: string, message?: string): string {
  const waNum = buildWhatsAppNumber(rawPhone);
  const base = `https://wa.me/${waNum}`;
  if (!message) return base;
  return `${base}?text=${encodeURIComponent(message)}`;
}
