import { Document, Page, StyleSheet, Text, View, renderToBuffer } from '@react-pdf/renderer';

// A made-up supplier invoice for a sandbox trial's sample data, so "Open the invoice"
// on a sample AP invoice shows a real-looking PDF. Every page is clearly marked SAMPLE:
// it is not from a real supplier and nobody owes anything on it.

export interface VendorInvoiceData {
  vendor: { name: string; address: string | null; email: string | null; gstNumber: string | null };
  billTo: string;
  invoiceNumber: string | null;
  /** e.g. "December 14, 2026" */
  invoiceDate: string;
  dueDate: string | null;
  poNumber: string | null;
  job: string | null;
  lines: { description: string; qty: string; uom: string; unitPrice: string; amount: string }[];
  subtotal: string;
  gst: string;
  pst: string | null;
  total: string;
}

const s = StyleSheet.create({
  page: { padding: 40, fontSize: 10, fontFamily: 'Helvetica', color: '#111111', lineHeight: 1.35 },
  stamp: {
    position: 'absolute',
    top: 300,
    left: 90,
    fontSize: 96,
    fontFamily: 'Helvetica-Bold',
    color: '#d33',
    opacity: 0.15,
    transform: 'rotate(-30deg)',
  },
  banner: { backgroundColor: '#fde8e8', color: '#9b1c1c', padding: 6, marginBottom: 16, textAlign: 'center', fontFamily: 'Helvetica-Bold' },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 18 },
  vendorName: { fontSize: 16, fontFamily: 'Helvetica-Bold' },
  title: { fontSize: 20, fontFamily: 'Helvetica-Bold', textAlign: 'right' },
  muted: { color: '#555555' },
  bold: { fontFamily: 'Helvetica-Bold' },
  boxes: { flexDirection: 'row', marginBottom: 16 },
  box: { flex: 1, border: '1pt solid #cccccc', padding: 8, marginRight: 8 },
  row: { flexDirection: 'row', borderBottom: '0.5pt solid #dddddd', paddingVertical: 4 },
  head: { flexDirection: 'row', borderBottom: '1pt solid #333333', paddingVertical: 4, fontFamily: 'Helvetica-Bold' },
  cDesc: { width: '46%' },
  cQty: { width: '12%', textAlign: 'right' },
  cUom: { width: '10%', textAlign: 'center' },
  cPrice: { width: '16%', textAlign: 'right' },
  cAmt: { width: '16%', textAlign: 'right' },
  totals: { marginTop: 10, marginLeft: '55%' },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  footer: { position: 'absolute', bottom: 20, left: 40, right: 40, color: '#9b1c1c', fontSize: 8, textAlign: 'center' },
});

function Kv({ k, v }: { k: string; v: string | null }) {
  if (!v) return null;
  return (
    <Text>
      <Text style={s.muted}>{k}: </Text>
      {v}
    </Text>
  );
}

function InvoiceDoc({ d }: { d: VendorInvoiceData }) {
  return (
    <Document title={`SAMPLE invoice ${d.invoiceNumber ?? ''} – ${d.vendor.name}`} author={d.vendor.name} creator="Bowron (sample data)">
      <Page size="LETTER" style={s.page}>
        <Text style={s.stamp} fixed>
          SAMPLE
        </Text>
        <Text style={s.banner}>SAMPLE INVOICE – made up for a Bowron trial. Not a real invoice; nothing is owed.</Text>
        <View style={s.header}>
          <View>
            <Text style={s.vendorName}>{d.vendor.name}</Text>
            {d.vendor.address && <Text style={s.muted}>{d.vendor.address}</Text>}
            {d.vendor.email && <Text style={s.muted}>{d.vendor.email}</Text>}
            {d.vendor.gstNumber && <Text style={s.muted}>GST/HST no. {d.vendor.gstNumber}</Text>}
          </View>
          <View>
            <Text style={s.title}>INVOICE</Text>
            <Text style={{ textAlign: 'right' }}>No. {d.invoiceNumber ?? '(none)'}</Text>
            <Text style={[s.muted, { textAlign: 'right' }]}>{d.invoiceDate}</Text>
          </View>
        </View>

        <View style={s.boxes}>
          <View style={s.box}>
            <Text style={s.bold}>Bill to</Text>
            <Text>{d.billTo}</Text>
          </View>
          <View style={[s.box, { marginRight: 0 }]}>
            <Kv k="Your PO" v={d.poNumber ?? '(not given)'} />
            <Kv k="Job" v={d.job} />
            <Kv k="Due" v={d.dueDate} />
            <Kv k="Currency" v="CAD" />
          </View>
        </View>

        <View style={s.head}>
          <Text style={s.cDesc}>Description</Text>
          <Text style={s.cQty}>Qty</Text>
          <Text style={s.cUom}>Unit</Text>
          <Text style={s.cPrice}>Unit price</Text>
          <Text style={s.cAmt}>Amount</Text>
        </View>
        {d.lines.map((l, i) => (
          <View key={i} style={s.row} wrap={false}>
            <Text style={s.cDesc}>{l.description}</Text>
            <Text style={s.cQty}>{l.qty}</Text>
            <Text style={s.cUom}>{l.uom}</Text>
            <Text style={s.cPrice}>{l.unitPrice}</Text>
            <Text style={s.cAmt}>{l.amount}</Text>
          </View>
        ))}

        <View style={s.totals}>
          <View style={s.totalRow}>
            <Text>Subtotal</Text>
            <Text>{d.subtotal}</Text>
          </View>
          <View style={s.totalRow}>
            <Text>GST 5%</Text>
            <Text>{d.gst}</Text>
          </View>
          {d.pst && (
            <View style={s.totalRow}>
              <Text>PST 7%</Text>
              <Text>{d.pst}</Text>
            </View>
          )}
          <View style={[s.totalRow, { borderTop: '1pt solid #333333', marginTop: 2, paddingTop: 4 }]}>
            <Text style={s.bold}>Total (CAD)</Text>
            <Text style={s.bold}>{d.total}</Text>
          </View>
        </View>

        <Text style={s.footer} fixed>
          SAMPLE – sample data for a Bowron trial · not a real invoice
        </Text>
      </Page>
    </Document>
  );
}

export async function renderVendorInvoicePdf(d: VendorInvoiceData): Promise<Buffer> {
  return renderToBuffer(<InvoiceDoc d={d} />);
}
