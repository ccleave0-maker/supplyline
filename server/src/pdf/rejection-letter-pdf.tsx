import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';

// The letter that goes to a supplier when we reject (return) one of their invoices.
// Company letterhead like the PO PDF; the invoice copy is attached to the email beside it.

export interface RejectionLetterData {
  companyName: string;
  companyCode: string;
  themeColor: string;
  logo: { data: Buffer; format: 'png' | 'jpg' } | null;
  /** Date of the letter, e.g. "December 14, 2026" */
  date: string;
  vendor: { name: string; contactName: string | null; email: string | null };
  invoice: { number: string | null; date: string | null; amount: string };
  poNumber: string | null;
  job: string | null;
  /** Why it's returned, one reason per entry */
  reasons: string[];
  /** Who to call or email about it */
  contact: { name: string; email: string | null };
}

const s = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: 'Helvetica', color: '#111111', lineHeight: 1.4 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24, paddingBottom: 10, borderBottom: '1pt solid #bbbbbb' },
  logo: { height: 38, maxWidth: 150, objectFit: 'contain' },
  title: { fontSize: 16, fontFamily: 'Helvetica-Bold', textAlign: 'right' },
  muted: { color: '#555555' },
  bold: { fontFamily: 'Helvetica-Bold' },
  para: { marginBottom: 10 },
  box: { border: '1pt solid #cccccc', padding: 8, marginBottom: 14 },
  row: { flexDirection: 'row', paddingVertical: 1 },
  label: { width: '32%', color: '#555555' },
  value: { width: '68%' },
  reason: { flexDirection: 'row', marginBottom: 4, paddingLeft: 6 },
  footer: { position: 'absolute', bottom: 20, left: 40, right: 40, color: '#777777', fontSize: 8, textAlign: 'center' },
});

function Detail({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <View style={s.row}>
      <Text style={s.label}>{label}</Text>
      <Text style={s.value}>{value}</Text>
    </View>
  );
}

function LetterDoc({ d }: { d: RejectionLetterData }) {
  const invoiceRef = d.invoice.number ? `invoice ${d.invoice.number}` : 'your invoice';
  return (
    <Document title={`Invoice returned ${d.invoice.number ?? ''} – ${d.companyName}`} author={d.companyName} creator="Bowron">
      <Page size="LETTER" style={s.page}>
        <View style={s.header}>
          <View>
            {d.logo ? <Image src={d.logo} style={s.logo} /> : <Text style={{ fontSize: 18, fontFamily: 'Helvetica-Bold', color: d.themeColor }}>{d.companyCode}</Text>}
            <Text style={{ marginTop: 3 }}>{d.companyName}</Text>
          </View>
          <View>
            <Text style={s.title}>INVOICE RETURNED</Text>
            <Text style={[s.muted, { textAlign: 'right' }]}>{d.date}</Text>
          </View>
        </View>

        <View style={s.para}>
          <Text style={s.bold}>{d.vendor.name}</Text>
          {d.vendor.contactName && d.vendor.contactName !== d.vendor.name && <Text>Attention: {d.vendor.contactName}</Text>}
          {d.vendor.email && <Text style={s.muted}>{d.vendor.email}</Text>}
        </View>

        <Text style={[s.para, s.bold]}>Re: {invoiceRef} – returned, not paid</Text>
        <Text style={s.para}>Hello {d.vendor.contactName ?? d.vendor.name},</Text>
        <Text style={s.para}>We are returning {invoiceRef}. It has not been approved for payment, for the reason(s) below. A copy of the invoice is attached.</Text>

        <View style={s.box}>
          <Detail label="Invoice number" value={d.invoice.number ?? '(no number)'} />
          <Detail label="Invoice date" value={d.invoice.date} />
          <Detail label="Amount (CAD)" value={d.invoice.amount} />
          <Detail label="PO number" value={d.poNumber} />
          <Detail label="Job / project" value={d.job} />
        </View>

        <Text style={[s.bold, { marginBottom: 4 }]}>Why it was returned</Text>
        <View style={s.para}>
          {d.reasons.map((r, i) => (
            <View key={i} style={s.reason}>
              <Text style={{ width: 12 }}>•</Text>
              <Text style={{ flex: 1 }}>{r}</Text>
            </View>
          ))}
        </View>

        <Text style={[s.bold, { marginBottom: 4 }]}>What to do next</Text>
        <Text style={s.para}>
          Please send a corrected invoice, or a credit note, that refers to {invoiceRef}
          {d.poNumber ? ` and shows PO ${d.poNumber}` : ''}. Please do not resend the same invoice unchanged. If you think this is a mistake, contact us before sending anything new.
        </Text>

        <Text style={[s.bold, { marginBottom: 4 }]}>Questions</Text>
        <Text style={s.para}>
          {d.contact.name}
          {d.contact.email ? ` – ${d.contact.email}` : ''}
          {', '}
          {d.companyName}
        </Text>

        <Text style={{ marginTop: 10 }}>Thank you,</Text>
        <Text>{d.contact.name}</Text>
        <Text style={s.muted}>{d.companyName}</Text>

        <Text style={s.footer} fixed>
          {d.companyName} · Invoice {d.invoice.number ?? ''} returned {d.date}
        </Text>
      </Page>
    </Document>
  );
}

export async function renderRejectionLetterPdf(d: RejectionLetterData): Promise<Buffer> {
  return renderToBuffer(<LetterDoc d={d} />);
}
