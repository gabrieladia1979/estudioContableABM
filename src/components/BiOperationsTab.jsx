import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  Database,
  FileSpreadsheet,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import biSnapshot from '../data/biSnapshot.json';
import {
  SAMPLE_ARCA_CSV,
  SAMPLE_MARKETPLACE_CSV,
  reconcileMarketplaceVsArca,
} from '../utils/backofficeReconciler';

const ANGLE_LABELS = {
  asesoramiento_general: 'Orden Contable, Balances & Impuestos',
  sueldos_laboral: 'Liquidación de Sueldos, F.931 & Paritarias',
  ingresos_brutos_iva: 'Convenio Multilateral, AGIP/ARBA & IVA',
  distrito_tech: 'Distrito Tecnológico & Servicios IT',
};

const formatArs = value =>
  new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).format(Number(value) || 0);

export default function BiOperationsTab({ liveArticles = [], scanInfo = null, aiReady = false }) {
  const [marketplaceCsv, setMarketplaceCsv] = useState(SAMPLE_MARKETPLACE_CSV);
  const [arcaCsv, setArcaCsv] = useState(SAMPLE_ARCA_CSV);
  const [tolerance, setTolerance] = useState(10);
  const [copiedReport, setCopiedReport] = useState(false);

  const reconciliation = useMemo(
    () => reconcileMarketplaceVsArca(marketplaceCsv, arcaCsv, { amountTolerance: Number(tolerance) || 0 }),
    [marketplaceCsv, arcaCsv, tolerance],
  );

  const handleCopyAuditSummary = async () => {
    const lines = [
      'ABM Estudio Contable · Reporte de Auditoría Marketplace vs ARCA',
      `- Operaciones válidas únicas: ${reconciliation.summary.cleanOperationsCount} (${formatArs(reconciliation.summary.totalActiveSales)})`,
      `- Cobros sin factura en ARCA: ${reconciliation.summary.missingInvoiceCount} (Exposición: ${formatArs(reconciliation.summary.unbilledExposure)})`,
      `- Diferencias de importe (> ${formatArs(tolerance)}): ${reconciliation.summary.amountMismatchCount}`,
      `- Notas de Crédito pendientes: ${reconciliation.summary.creditNoteNeededCount}`,
      `- Anomalías de calidad bloqueadas: ${reconciliation.summary.dataQualityAnomaliesCount}`,
    ];
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lines.join('\n'));
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = lines.join('\n');
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        textarea.remove();
      }
      setCopiedReport(true);
      window.setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      setCopiedReport(false);
    }
  };

  const livePublishedCount = useMemo(() => {
    const fromLive = Array.isArray(liveArticles)
      ? liveArticles.filter(a => a.status === 'published').length
      : 0;
    return Math.max(fromLive, biSnapshot.contentAndAiReadiness?.publishedArticlesCount || 0);
  }, [liveArticles]);

  const maxBarrioCount = Math.max(
    1,
    ...(biSnapshot.dimensions?.localByBarrio || []).map(item => item.count),
  );

  const summary = biSnapshot.ssotSummary || {};
  const dq = biSnapshot.dataQuality || { qualityScore: 100, counters: {}, sampleIssues: [] };

  return (
    <section aria-label="Tablero de Business Intelligence y Automatización de Backoffice" className="bi-dashboard">
      {/* KPIs principales SSOT */}
      <div className="bi-kpi-grid">
        <article className="bi-kpi-card">
          <div className="bi-kpi-head">
            <span>Universo B2B (SSOT)</span>
            <Database size={17} />
          </div>
          <strong>{(summary.totalUniqueAccounts || 0).toLocaleString('es-AR')}</strong>
          <small>Cuentas únicas deduplicadas y filtradas por Ley 25.326</small>
        </article>

        <article className="bi-kpi-card">
          <div className="bi-kpi-head">
            <span>Data Quality Score</span>
            <ShieldCheck size={17} />
          </div>
          <strong>{dq.qualityScore}%</strong>
          <small>
            {dq.counters?.invalidEmails || 0} emails inválidos y {dq.counters?.publicSectorRestricted || 0} .gob.ar bloqueados
          </small>
        </article>

        <article className="bi-kpi-card">
          <div className="bi-kpi-head">
            <span>Activos CABA Sur + Recuperados</span>
            <BarChart3 size={17} />
          </div>
          <strong>{(summary.verifiedLocalAccounts || 0) + (summary.recoveredBounceAccounts || 0)}</strong>
          <small>
            {summary.verifiedLocalAccounts || 0} Comuna 4/5 · {summary.recoveredBounceAccounts || 0} rebotes recuperados
          </small>
        </article>

        <article className="bi-kpi-card">
          <div className="bi-kpi-head">
            <span>Base RAG / IA & Resiliencia</span>
            <RefreshCw size={17} />
          </div>
          <strong>{livePublishedCount} notas · DLQ: {summary.dlqPendingCount || 0}</strong>
          <small>
            {aiReady ? 'LLM activo + Retry Exponencial' : 'Motor Editorial determinístico + Fallback activo'}
          </small>
        </article>
      </div>

      {/* Embudo comercial + Distribución territorial */}
      <div className="bi-two-col">
        <article className="news-editor-detail">
          <div className="news-editor-meta">
            <span>Single Source of Truth</span>
            <span>ETL Auditado</span>
          </div>
          <h2>1. Embudo Comercial Unificado (Outreach → CRM)</h2>
          <p className="text-sm text-primary-700 mb-4">
            Consolida automáticamente <code>prospects.json</code>, planillas de rebotes recuperados, logs SMTP y oportunidades de <code>marketing/seguimiento.csv</code>.
          </p>
          <div className="bi-funnel-list">
            {(biSnapshot.funnel || []).map(row => (
              <div key={row.step} className="bi-funnel-row">
                <div>
                  <strong>{row.step}</strong>
                  <span>{row.note}</span>
                </div>
                <b className="bi-funnel-badge">{row.count.toLocaleString('es-AR')}</b>
              </div>
            ))}
          </div>
        </article>

        <article className="news-editor-detail">
          <div className="news-editor-meta">
            <span>Segmentación Territorial y Rubro</span>
            <span>Comuna 4 & 5</span>
          </div>
          <h2>2. Cobertura Local por Barrio y Ángulo Contable</h2>
          <h3 className="mt-4 mb-2">Empresas verificadas por barrio</h3>
          <div className="bi-bars">
            {(biSnapshot.dimensions?.localByBarrio || []).map(item => {
              const pct = Math.round((item.count / maxBarrioCount) * 100);
              return (
                <div key={item.label} className="bi-bar-row">
                  <div className="bi-bar-labels">
                    <span>{item.label}</span>
                    <strong>{item.count}</strong>
                  </div>
                  <div className="bi-bar-track">
                    <div className="bi-bar-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>

          <h3 className="mt-6 mb-2">Ángulo de propuesta B2B asignado por motor</h3>
          <div className="bi-funnel-list">
            {(biSnapshot.dimensions?.localByAngle || []).map(item => (
              <div key={item.label} className="bi-funnel-row">
                <div>
                  <strong>{ANGLE_LABELS[item.label] || item.label}</strong>
                </div>
                <b className="bi-funnel-badge">{item.count}</b>
              </div>
            ))}
          </div>
        </article>
      </div>

      {/* Gobernanza, Calidad de Datos y Seguridad */}
      <article className="news-editor-detail mt-6">
        <div className="news-editor-meta">
          <span>Data Quality & Security</span>
          <span>{biSnapshot.governance?.lawCompliance}</span>
          {biSnapshot.generatedAt && <span>Último ETL SSOT: {new Date(biSnapshot.generatedAt).toLocaleString('es-AR')}</span>}
          {scanInfo?.checkedAt && <span>Último escaneo fuentes: {new Date(scanInfo.checkedAt).toLocaleString('es-AR')}</span>}
        </div>
        <h2>3. Reglas de Calidad de Datos, Resiliencia y Cumplimiento Normativo</h2>
        <div className="bi-two-col mt-4">
          <div className="ig-copy-box">
            <strong>Controles activos en el pipeline</strong>
            <ul className="bi-check-list">
              {(biSnapshot.governance?.securityControls || []).map(rule => (
                <li key={rule}>
                  <CheckCircle2 size={15} className="inline mr-2 text-emerald-700" />
                  <span>{rule}</span>
                </li>
              ))}
              <li>
                <CheckCircle2 size={15} className="inline mr-2 text-emerald-700" />
                <span>Retries con Backoff Exponencial + Jitter, Circuit Breaker y Dead Letter Queue ante fallos transitorios de APIs/IA.</span>
              </li>
            </ul>
          </div>

          <div className="ig-copy-box">
            <strong>Muestra de anomalías interceptadas por el ETL antes del envío</strong>
            <ul className="bi-anomaly-list">
              {(dq.sampleIssues || []).slice(0, 6).map((issue, idx) => (
                <li key={`${issue.rule}-${idx}`}>
                  <AlertTriangle size={14} className="inline mr-1 text-amber-700" />
                  <strong>[{issue.rule}]</strong> {issue.detail}
                </li>
              ))}
              {!(dq.sampleIssues || []).length && (
                <li>✅ Sin anomalías de calidad detectadas en el último ETL.</li>
              )}
            </ul>
          </div>
        </div>
      </article>

      {/* Conciliador interactivo de Backoffice Contable: Marketplace vs ARCA */}
      <article className="news-editor-detail mt-6">
        <div className="news-editor-meta">
          <span><FileSpreadsheet size={13} className="inline mr-1" />Automatización de Backoffice Contable</span>
          <span>Mercado Libre / Tiendanube vs. Mis Comprobantes ARCA</span>
        </div>
        <h2>4. Auditoría Continua: Conciliador de Ventas Marketplace vs. Facturación ARCA</h2>
        <p className="text-sm text-primary-700">
          Pegá o editá el CSV de cobros del e-commerce/marketplace y el CSV de comprobantes emitidos en ARCA. El motor valida calidad de datos (frena montos en cero e IDs duplicados) y detecta omisiones de facturación, diferencias de importe y Notas de Crédito pendientes.
        </p>

        <div className="bi-two-col mt-5">
          <label>
            CSV Operaciones Marketplace / E-commerce
            <textarea
              rows={8}
              className="font-mono text-xs"
              value={marketplaceCsv}
              onChange={e => setMarketplaceCsv(e.target.value)}
            />
          </label>
          <label>
            CSV Mis Comprobantes Emitidos (ARCA)
            <textarea
              rows={8}
              className="font-mono text-xs"
              value={arcaCsv}
              onChange={e => setArcaCsv(e.target.value)}
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-4">
          <label className="bi-inline-label">
            Tolerancia de redondeo ($ ARS):
            <input
              type="number"
              min={0}
              max={5000}
              value={tolerance}
              onChange={e => setTolerance(e.target.value)}
              style={{ width: '110px' }}
            />
          </label>
          <button
            type="button"
            onClick={() => {
              setMarketplaceCsv(SAMPLE_MARKETPLACE_CSV);
              setArcaCsv(SAMPLE_ARCA_CSV);
              setTolerance(10);
            }}
          >
            Restaurar lote de prueba
          </button>
          <button type="button" className="is-primary" onClick={handleCopyAuditSummary}>
            {copiedReport ? <Check size={14} className="inline mr-1" /> : <Copy size={14} className="inline mr-1" />}
            <span>{copiedReport ? 'Resumen copiado' : 'Copiar resumen ejecutivo'}</span>
          </button>
        </div>

        <div className="bi-kpi-grid mt-5">
          <div className="bi-kpi-card">
            <span>Ventas Netas Validadas</span>
            <strong>{formatArs(reconciliation.summary.totalActiveSales)}</strong>
            <small>{reconciliation.summary.cleanOperationsCount} operaciones únicas limpias</small>
          </div>
          <div className="bi-kpi-card">
            <span>Exposición Sin Facturar en ARCA</span>
            <strong className={reconciliation.summary.unbilledExposure > 0 ? 'text-amber-800' : ''}>
              {formatArs(reconciliation.summary.unbilledExposure)}
            </strong>
            <small>{reconciliation.summary.missingInvoiceCount} cobros pendientes de emitir factura</small>
          </div>
          <div className="bi-kpi-card">
            <span>Desvíos de Importe / NC</span>
            <strong>
              {reconciliation.summary.amountMismatchCount} dif. · {reconciliation.summary.creditNoteNeededCount} NC
            </strong>
            <small>Ventas modificadas o canceladas con factura activa</small>
          </div>
          <div className="bi-kpi-card">
            <span>Anomalías Bloqueadas (Data Quality)</span>
            <strong>{reconciliation.summary.dataQualityAnomaliesCount}</strong>
            <small>Duplicados o importes en $0 descartados al ingestar</small>
          </div>
        </div>

        <div className="bi-two-col mt-5">
          <div className="ig-copy-box">
            <strong>Hallazgos contables accionables</strong>
            <ul className="bi-anomaly-list">
              {reconciliation.missingInvoices.map(item => (
                <li key={item.opId}>
                  <strong>[SIN FACTURA]</strong> {item.opId} ({item.canal}) por {formatArs(item.amount)} — {item.action}.
                </li>
              ))}
              {reconciliation.amountMismatches.map(item => (
                <li key={item.opId}>
                  <strong>[DIFERENCIA {formatArs(item.difference)}]</strong> {item.opId} vs {item.comprobante} (Venta: {formatArs(item.saleAmount)} / ARCA: {formatArs(item.arcaAmount)}).
                </li>
              ))}
              {reconciliation.creditNoteNeeded.map(item => (
                <li key={item.opId}>
                  <strong>[NOTA DE CRÉDITO]</strong> {item.opId} figura cancelada pero tiene {item.comprobante} emitida por {formatArs(item.amount)}.
                </li>
              ))}
              {!reconciliation.missingInvoices.length && !reconciliation.amountMismatches.length && !reconciliation.creditNoteNeeded.length && (
                <li>✅ 100% de las operaciones activas están conciliadas con ARCA.</li>
              )}
            </ul>
          </div>

          <div className="ig-copy-box">
            <strong>Validaciones de calidad de datos (Unit Checks sobre ingesta)</strong>
            <ul className="bi-anomaly-list">
              {reconciliation.anomalies.map((anom, idx) => (
                <li key={`${anom.ref}-${idx}`}>
                  <strong>[{anom.type}]</strong> {anom.ref}: {anom.detail}
                </li>
              ))}
              {reconciliation.unlinkedArcaInvoices.map(inv => (
                <li key={inv.comprobante}>
                  <strong>[VENTA EXTERNA / ERP]</strong> {inv.comprobante} ({inv.opRef}) por {formatArs(inv.amount)}: {inv.note}.
                </li>
              ))}
              {!reconciliation.anomalies.length && !reconciliation.unlinkedArcaInvoices.length && (
                <li>✅ Sin anomalías de calidad ni comprobantes externos pendientes de cruce.</li>
              )}
            </ul>
          </div>
        </div>
      </article>
    </section>
  );
}
