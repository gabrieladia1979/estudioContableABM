import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildBiWarehouseSnapshot, parseCsvRecords } from '../server/bi-warehouse.mjs';
import { readDeadLetterQueue } from '../server/resilience.mjs';

async function readTextSafe(path) {
  try {
    return await readFile(resolve(path), 'utf8');
  } catch {
    return '';
  }
}

async function readJsonSafe(path, fallback = []) {
  try {
    const raw = await readFile(resolve(path), 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function main() {
  console.log('📊 Ejecutando pipeline ETL · ABM Business Intelligence & SSOT...');

  const [
    localProspects,
    localDraftCsv,
    recoveredCsv,
    legacyPendingCsv,
    campaignLog,
    dlqEntries,
    crmCsv,
    publishedNews,
    instagramKits,
  ] = await Promise.all([
    readJsonSafe('outreach/prospects.json', []),
    readTextSafe('outreach/contactos_nuevos_estado_2026-10-26.csv'),
    readTextSafe('outreach/recuperados_rebotes_y_cambios_2026-12-02.csv'),
    readTextSafe('outreach/base_pendiente_de_envio_2026-11-02.csv'),
    readJsonSafe('outreach/campaign-log.json', []),
    readDeadLetterQueue(resolve('outreach/dlq.json')),
    readTextSafe('marketing/seguimiento.csv'),
    readJsonSafe('src/data/publishedNews.json', []),
    readJsonSafe('src/data/instagramKits.json', []),
  ]);

  const snapshot = buildBiWarehouseSnapshot({
    localProspects,
    localDraftStates: parseCsvRecords(localDraftCsv),
    recoveredRows: parseCsvRecords(recoveredCsv),
    legacyPending: parseCsvRecords(legacyPendingCsv),
    campaignLog,
    dlqEntries,
    crmRows: parseCsvRecords(crmCsv),
    publishedNews,
    instagramKits,
  });

  const outJsonPath = resolve('src/data/biSnapshot.json');
  const existing = await readJsonSafe(outJsonPath, null);
  const stripTs = data => (data && typeof data === 'object' ? { ...data, generatedAt: null } : null);
  if (existing && JSON.stringify(stripTs(existing)) === JSON.stringify(stripTs(snapshot))) {
    console.log(`ℹ️ Snapshot SSOT sin cambios en ${outJsonPath} (se conserva generatedAt=${existing.generatedAt})`);
    return;
  }

  await mkdir(resolve('src/data'), { recursive: true });
  await writeFile(outJsonPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

  console.log(`✅ Snapshot SSOT generado en ${outJsonPath}`);
  console.log(`   • Cuentas B2B únicas (SSOT): ${snapshot.ssotSummary.totalUniqueAccounts}`);
  console.log(`   • Prospectos locales CABA Sur: ${snapshot.ssotSummary.verifiedLocalAccounts}`);
  console.log(`   • Rebotes recuperados y reenviados: ${snapshot.ssotSummary.recoveredBounceAccounts}`);
  console.log(`   • Data Quality Score: ${snapshot.dataQuality.qualityScore}% (anomalías filtradas: ${snapshot.dataQuality.counters.invalidEmails} emails inválidos, ${snapshot.dataQuality.counters.publicSectorRestricted} dominios estatales)`);
}

main().catch(error => {
  console.error('❌ Falló el pipeline ETL de BI:', error.message);
  process.exit(1);
});
