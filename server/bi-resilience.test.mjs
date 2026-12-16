import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createCircuitBreaker,
  enqueueDeadLetter,
  fetchWithRetry,
  isTransientError,
  readDeadLetterQueue,
  withExponentialBackoff,
} from './resilience.mjs';
import {
  buildBiWarehouseSnapshot,
  isValidEmailAddress,
  parseCsvRecords,
  runDataQualityChecks,
} from './bi-warehouse.mjs';
import {
  SAMPLE_ARCA_CSV,
  SAMPLE_MARKETPLACE_CSV,
  reconcileMarketplaceVsArca,
} from '../src/utils/backofficeReconciler.js';

test('withExponentialBackoff reintenta fallos transitorios (429/503) y corta inmediato en errores permanentes (400)', async () => {
  let calls = 0;
  const result = await withExponentialBackoff(
    async () => {
      calls += 1;
      if (calls < 3) {
        const err = new Error('Rate limit 429');
        err.status = 429;
        throw err;
      }
      return 'ok-after-retries';
    },
    { maxAttempts: 4, baseDelayMs: 1, sleepImpl: async () => {} },
  );
  assert.equal(result.value, 'ok-after-retries');
  assert.equal(result.attempts, 3);

  let nonTransientCalls = 0;
  await assert.rejects(
    withExponentialBackoff(
      async () => {
        nonTransientCalls += 1;
        const err = new Error('Bad Request');
        err.status = 400;
        throw err;
      },
      { maxAttempts: 4, baseDelayMs: 1, sleepImpl: async () => {} },
    ),
    /Bad Request/,
  );
  assert.equal(nonTransientCalls, 1);
  assert.equal(isTransientError({ status: 503 }), true);
  assert.equal(isTransientError({ status: 401 }), false);
});

test('fetchWithRetry crea un AbortSignal nuevo por intento cuando usa timeoutMs, respeta Retry-After y CircuitBreaker abre al superar umbral', async () => {
  let step = 0;
  const seenSignals = [];
  const recordedDelays = [];
  const response = await fetchWithRetry(
    'https://api.ejemplo.test/v1',
    {},
    {
      timeoutMs: 5000,
      fetcher: async (_url, options) => {
        step += 1;
        seenSignals.push(options.signal);
        if (step === 1) return new Response('Rate limited', { status: 429, headers: { 'retry-after': '2' } });
        return Response.json({ ok: true });
      },
      retryOptions: {
        maxAttempts: 3,
        baseDelayMs: 50,
        maxDelayMs: 3000,
        sleepImpl: async ms => { recordedDelays.push(ms); },
      },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(seenSignals.length, 2);
  assert.notEqual(seenSignals[0], seenSignals[1]);
  assert.equal(recordedDelays[0], 2000);

  let clock = 1000;
  const breaker = createCircuitBreaker({ failureThreshold: 2, cooldownMs: 5000, now: () => clock });
  await assert.rejects(() => breaker.execute(async () => { throw new Error('timeout'); }));
  await assert.rejects(() => breaker.execute(async () => { throw new Error('timeout'); }));
  assert.equal(breaker.status().state, 'OPEN');
  await assert.rejects(() => breaker.execute(async () => 'never'), /Circuit breaker OPEN/);

  clock += 6000;
  assert.equal(breaker.status().state, 'HALF_OPEN');
  assert.equal(await breaker.execute(async () => 'recovered'), 'recovered');
  assert.equal(breaker.status().state, 'CLOSED');
});

test('Dead Letter Queue deduplica por clave de idempotencia y acumula intentos fallidos', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'abm-dlq-test-'));
  try {
    const dlqFile = join(dir, 'dlq.json');
    await enqueueDeadLetter(dlqFile, {
      pipeline: 'outreach-smtp',
      idempotencyKey: '00ABM-1:contacto@empresa.com.ar',
      payload: { id: '00ABM-1' },
      error: 'SMTP timeout',
      transient: true,
      attempts: 3,
    });
    await enqueueDeadLetter(dlqFile, {
      pipeline: 'outreach-smtp',
      idempotencyKey: '00ABM-1:contacto@empresa.com.ar',
      payload: { id: '00ABM-1' },
      error: 'SMTP timeout again',
      transient: true,
      attempts: 3,
    });
    const queue = await readDeadLetterQueue(dlqFile);
    assert.equal(queue.length, 1);
    assert.equal(queue[0].attempts, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('BI Warehouse SSOT deduplica cuentas, excluye emails corruptos y dominios estatales .gob.ar', () => {
  assert.equal(isValidEmailAddress('-@gmail.com'), false);
  assert.equal(isValidEmailAddress('info@empresa.com.ar'), true);

  const csvRows = parseCsvRecords('\uFEFFid,empresa,email\n1,"Empresa, S.A.",info@empresa.com.ar\n2,Organismo,compras@anmac.gob.ar\n3,Invalido,-@gmail.com');
  assert.equal(csvRows.length, 3);
  assert.equal(csvRows[0].id, '1');

  const snapshot = buildBiWarehouseSnapshot({
    localProspects: [
      { id: '00ABM-1', empresa: 'Empresa S.A.', barrio: 'Parque Patricios', rubro: 'software', email: 'info@empresa.com.ar', angulo: 'distrito_tech', estado: 'pendiente' },
    ],
    legacyPending: csvRows,
    recoveredRows: [
      { empresa: 'TUCSON S.A.', email_actual: 'compras@tucson.com.ar', categoria: 'rebote_recuperado_web', estado_reenvio: 'ENVIADO_2026-12-02' },
    ],
    publishedNews: [
      { id: 'n1', category: 'Impuestos', sources: [{ url: 'https://www.arca.gob.ar/nota' }] },
    ],
  });

  // info@empresa.com.ar se deduplica entre local y legacy; .gob.ar y -@gmail.com se excluyen del SSOT B2B
  assert.equal(snapshot.ssotSummary.totalUniqueAccounts, 2);
  assert.equal(snapshot.dataQuality.counters.invalidEmails, 1);
  assert.equal(snapshot.dataQuality.counters.publicSectorRestricted, 1);
  assert.equal(snapshot.contentAndAiReadiness.ragGroundingReady, true);

  const badNewsCheck = runDataQualityChecks({
    publishedNews: [{ id: 'bad', sources: [{ url: 'http://inseguro.local' }] }],
  });
  assert.equal(badNewsCheck.passedHardAssertions, false);
});

test('Conciliador Backoffice detecta ventas sin factura ARCA, diferencias de importe, NC pendientes y bloquea $0 o duplicados', () => {
  const result = reconcileMarketplaceVsArca(SAMPLE_MARKETPLACE_CSV, SAMPLE_ARCA_CSV, { amountTolerance: 10 });
  assert.equal(result.summary.dataQualityAnomaliesCount, 2); // 1 duplicado (ML-900103) + 1 importe en 0 (TN-440020)
  assert.equal(result.summary.matchedCount, 1); // ML-900101
  assert.equal(result.summary.missingInvoiceCount, 2); // TN-440019 y ML-900103
  assert.equal(result.summary.amountMismatchCount, 1); // ML-900102 ($5.000 dif)
  assert.equal(result.summary.creditNoteNeededCount, 1); // ML-900104 cancelada con FC-A emitida
  assert.equal(result.unlinkedArcaInvoices.length, 1); // ERP-MANUAL-77
});

test('Conciliador soporta CSV con comas entrecomilladas, miles AR (125.400) y detecta doble factura o NC emitida en ARCA', () => {
  const mpCsv = [
    'operacion_id,fecha,canal,estado,importe_total',
    'OP-1,2026-12-01,"Mercado Libre, Full",cobrada,"125.400"',
    'OP-2,2026-12-01,Tiendanube,cancelada,"50.000,00"',
  ].join('\n');
  const arcaCsv = [
    'comprobante,operacion_ref,fecha_emision,tipo,importe_total',
    'FC-1,OP-1,2026-12-01,Factura B,"60.000"',
    'FC-2,OP-1,2026-12-01,Factura B,"65.400"',
    'FC-3,OP-2,2026-12-01,Factura B,"50.000,00"',
    'NC-1,OP-2,2026-12-01,Nota de Crédito B,"50.000,00"',
  ].join('\n');

  const res = reconcileMarketplaceVsArca(mpCsv, arcaCsv, { amountTolerance: 0 });
  assert.equal(res.summary.matchedCount, 1); // 60.000 + 65.400 = 125.400
  assert.equal(res.summary.creditNoteNeededCount, 0); // OP-2 ya tiene NC-1 emitida
  assert.equal(res.anomalies.some(a => a.type === 'DUPLICATE_ARCA_INVOICE_FOR_OP'), true);
});
