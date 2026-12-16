/**
 * Motor de Conciliación y Auditoría Continua de Backoffice Contable (ABM)
 * Cruza operaciones de ventas (Mercado Libre / Tiendanube / ERP) contra
 * comprobantes emitidos en ARCA ("Mis Comprobantes Emitidos").
 *
 * Detecta:
 *  - Operaciones cobradas sin factura emitida en ARCA (riesgo fiscal / subfacturación involuntaria)
 *  - Comprobantes emitidos sin operación comercial asociada o anulaciones pendientes (NC)
 *  - Diferencias de importe mayores a la tolerancia parametrizable
 *  - Anomalías de calidad de datos: montos <= 0, fechas inválidas o IDs de operación duplicados
 */

function parseArgentineAmount(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const text = String(raw ?? '').trim().replace(/\$/g, '').replace(/\s+/g, '');
  if (!text) return NaN;
  // Formato argentino con coma decimal (ej. 125.400,50 o 89200,50)
  if (text.includes(',') && text.lastIndexOf(',') > text.lastIndexOf('.')) {
    return Number(text.replace(/\./g, '').replace(',', '.'));
  }
  // Formato argentino entero con separador de miles por punto (ej. 125.400 o 1.250.000)
  if (/^-?\d{1,3}(\.\d{3})+$/.test(text)) {
    return Number(text.replace(/\./g, ''));
  }
  return Number(text.replace(/,/g, ''));
}

function parseSimpleCsv(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!text.trim()) return [];
  const firstLine = text.split('\n', 1)[0] || '';
  const delimiter = firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some(cell => cell.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map(h => h.trim().toLowerCase());
  return rows.slice(1).map((cells, index) => {
    const record = { _line: index + 2 };
    headers.forEach((h, i) => {
      record[h] = (cells[i] ?? '').trim();
    });
    return record;
  });
}

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim());
}

export const SAMPLE_MARKETPLACE_CSV = [
  'operacion_id,fecha,canal,cliente_doc,estado,importe_total',
  'ML-900101,2026-11-28,Mercado Libre,20345551112,cobrada,148500.00',
  'ML-900102,2026-11-28,Mercado Libre,27312224449,cobrada,89200.50',
  'TN-440019,2026-11-29,Tiendanube,30715544332,cobrada,310000.00',
  'ML-900103,2026-11-29,Mercado Libre,20289997774,cobrada,64500.00',
  'ML-900103,2026-11-29,Mercado Libre,20289997774,cobrada,64500.00',
  'ML-900104,2026-11-30,Mercado Libre,27298881116,cancelada,42000.00',
  'TN-440020,2026-11-30,Tiendanube,20334448881,cobrada,0',
].join('\n');

export const SAMPLE_ARCA_CSV = [
  'comprobante,operacion_ref,fecha_emision,cuit_receptor,tipo,importe_total',
  'FC-B-0004-00012810,ML-900101,2026-11-28,20345551112,Factura B,148500.00',
  'FC-B-0004-00012811,ML-900102,2026-11-28,27312224449,Factura B,84200.50',
  'FC-A-0004-00003105,ML-900104,2026-11-30,27298881116,Factura A,42000.00',
  'FC-A-0004-00003106,ERP-MANUAL-77,2026-11-30,30709988771,Factura A,195000.00',
].join('\n');

export function reconcileMarketplaceVsArca(
  marketplaceInput,
  arcaInput,
  { amountTolerance = 10 } = {},
) {
  const salesRows = Array.isArray(marketplaceInput) ? marketplaceInput : parseSimpleCsv(marketplaceInput);
  const arcaRows = Array.isArray(arcaInput) ? arcaInput : parseSimpleCsv(arcaInput);

  const anomalies = [];
  const cleanSales = new Map();

  for (const row of salesRows) {
    const opId = String(row.operacion_id || row.order_id || row.id || '').trim();
    const amount = parseArgentineAmount(row.importe_total ?? row.total ?? row.monto);
    const fecha = String(row.fecha || '').trim();
    const estado = String(row.estado || 'cobrada').trim().toLowerCase();

    if (!opId) {
      anomalies.push({ type: 'DATA_QUALITY_ERROR', severity: 'high', ref: `Línea ${row._line || '?'}`, detail: 'Venta sin ID de operación (clave primaria nula).' });
      continue;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      anomalies.push({ type: 'INVALID_ZERO_OR_NEGATIVE_AMOUNT', severity: 'high', ref: opId, detail: `Importe inválido o en cero (${row.importe_total}) en canal ${row.canal || 'e-commerce'}. Bloqueado antes de ingresar al tablero.` });
      continue;
    }
    if (fecha && !isIsoDate(fecha)) {
      anomalies.push({ type: 'INVALID_DATE_FORMAT', severity: 'medium', ref: opId, detail: `Fecha fuera de estándar ISO (${fecha}).` });
    }
    if (cleanSales.has(opId)) {
      anomalies.push({ type: 'DUPLICATE_OPERATION_ID', severity: 'high', ref: opId, detail: `Operación duplicada en ingesta de ventas ($${amount.toLocaleString('es-AR')}). Se deduplicó para no inflar facturación.` });
      continue;
    }

    cleanSales.set(opId, {
      opId,
      fecha,
      canal: row.canal || 'Marketplace',
      doc: String(row.cliente_doc || '').trim(),
      estado,
      amount,
    });
  }

  const arcaInvoices = [];
  const arcaByRef = new Map();
  const creditNotesByRef = new Set();

  for (const row of arcaRows) {
    const compId = String(row.comprobante || row.nro_comprobante || '').trim();
    const opRef = String(row.operacion_ref || row.referencia || '').trim();
    const tipo = String(row.tipo || 'Factura').trim();
    const amount = parseArgentineAmount(row.importe_total ?? row.total ?? row.monto);

    if (!compId || !Number.isFinite(amount) || amount <= 0) {
      anomalies.push({ type: 'ARCA_DATA_QUALITY', severity: 'high', ref: compId || 'SIN-NRO', detail: 'Comprobante ARCA sin número o con importe <= 0.' });
      continue;
    }

    const isCreditNote = /^(nc|nota de cr[eé]dito)/i.test(tipo);
    const invoiceRecord = {
      compId,
      opRef,
      fecha: String(row.fecha_emision || '').trim(),
      doc: String(row.cuit_receptor || '').trim(),
      tipo,
      isCreditNote,
      amount,
    };
    arcaInvoices.push(invoiceRecord);

    if (isCreditNote) {
      if (opRef) creditNotesByRef.add(opRef);
      continue;
    }

    const key = opRef || compId;
    if (arcaByRef.has(key)) {
      const existing = arcaByRef.get(key);
      anomalies.push({
        type: 'DUPLICATE_ARCA_INVOICE_FOR_OP',
        severity: 'high',
        ref: key,
        detail: `Múltiples facturas ARCA para la misma operación (${existing.compId} y ${compId}).`,
      });
      existing.amount = Number((existing.amount + amount).toFixed(2));
      existing.compId = `${existing.compId}, ${compId}`;
    } else {
      arcaByRef.set(key, { ...invoiceRecord });
    }
  }

  const matched = [];
  const missingInvoices = [];
  const amountMismatches = [];
  const creditNoteNeeded = [];

  for (const [opId, sale] of cleanSales.entries()) {
    const invoice = arcaByRef.get(opId);
    if (sale.estado === 'cancelada' || sale.estado === 'devuelta') {
      if (invoice && !creditNotesByRef.has(opId)) {
        creditNoteNeeded.push({
          opId,
          comprobante: invoice.compId,
          canal: sale.canal,
          amount: invoice.amount,
          action: 'Emitir Nota de Crédito en ARCA por venta cancelada/devuelta',
        });
      }
      continue;
    }

    if (!invoice) {
      missingInvoices.push({
        opId,
        canal: sale.canal,
        fecha: sale.fecha,
        doc: sale.doc,
        amount: sale.amount,
        action: 'Emitir comprobante electrónico pendiente en ARCA',
      });
      continue;
    }

    const diff = Number((sale.amount - invoice.amount).toFixed(2));
    if (Math.abs(diff) > amountTolerance) {
      amountMismatches.push({
        opId,
        comprobante: invoice.compId,
        canal: sale.canal,
        saleAmount: sale.amount,
        arcaAmount: invoice.amount,
        difference: diff,
        action: diff > 0 ? 'Ajustar diferencia subfacturada (percepción/envío)' : 'Revisar sobrefacturación / descuento no aplicado',
      });
    } else {
      matched.push({
        opId,
        comprobante: invoice.compId,
        canal: sale.canal,
        amount: sale.amount,
      });
    }
  }

  const unlinkedArcaInvoices = [];
  for (const inv of arcaInvoices) {
    if (!inv.isCreditNote && (!inv.opRef || !cleanSales.has(inv.opRef))) {
      unlinkedArcaInvoices.push({
        comprobante: inv.compId,
        opRef: inv.opRef || 'Sin referencia',
        amount: inv.amount,
        note: 'Facturado por fuera del marketplace (ERP / venta directa B2B)',
      });
    }
  }

  const totalActiveSales = [...cleanSales.values()]
    .filter(s => !['cancelada', 'devuelta'].includes(s.estado))
    .reduce((sum, s) => sum + s.amount, 0);

  const totalArcaBilled = arcaInvoices
    .reduce((sum, inv) => sum + (inv.isCreditNote ? -inv.amount : inv.amount), 0);

  const unbilledExposure = missingInvoices.reduce((sum, item) => sum + item.amount, 0);

  return {
    summary: {
      cleanOperationsCount: cleanSales.size,
      arcaInvoicesCount: arcaInvoices.length,
      matchedCount: matched.length,
      missingInvoiceCount: missingInvoices.length,
      amountMismatchCount: amountMismatches.length,
      creditNoteNeededCount: creditNoteNeeded.length,
      dataQualityAnomaliesCount: anomalies.length,
      totalActiveSales: Number(totalActiveSales.toFixed(2)),
      totalArcaBilled: Number(totalArcaBilled.toFixed(2)),
      unbilledExposure: Number(unbilledExposure.toFixed(2)),
    },
    missingInvoices,
    amountMismatches,
    creditNoteNeeded,
    unlinkedArcaInvoices,
    anomalies,
    matched,
  };
}
