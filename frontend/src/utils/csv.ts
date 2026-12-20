import { Lead } from "../types";

function escapeCsvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadLeadsCsvClient(leads: Lead[], filenamePrefix = "ascii-leaddesk-leads"): void {
  const headers = [
    "ID",
    "Business Name",
    "Contact Person",
    "Phone",
    "WhatsApp",
    "Status",
    "Next Follow-Up",
    "Conversation Summary",
    "Call Count",
    "Last Call At",
    "Last Call Outcome",
    "Created At",
    "Updated At",
  ];

  const rows = leads.map((lead) => {
    const lastCall = lead.call_logs?.[0];
    const wa = lead.whatsapp_same_as_phone ? lead.phone : lead.whatsapp_number || "";
    return [
      lead.id,
      lead.business_name,
      lead.contact_person || "",
      lead.phone,
      wa,
      lead.status,
      lead.next_follow_up_at || "",
      lead.summary || "",
      lead.call_logs?.length || 0,
      lastCall?.called_at || "",
      lastCall?.outcome || "",
      lead.created_at,
      lead.updated_at,
    ]
      .map(escapeCsvCell)
      .join(",");
  });

  const csvContent = "\ufeff" + [headers.join(","), ...rows].join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const dateTag = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `${filenamePrefix}-${dateTag}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
