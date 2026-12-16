const EMAIL_REGEX = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const PUBLIC_SECTOR_DOMAIN_REGEX = /\.(gob|gov|mil)(\.[a-z]{2})?$/i;

export function parseCsvRecords(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!text.trim()) return [];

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
    } else if (ch === ',') {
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

  const headers = rows[0].map(h => h.trim());
  return rows.slice(1).map(cells => {
    const record = {};
    for (let i = 0; i < headers.length; i += 1) {
      record[headers[i]] = (cells[i] ?? '').trim();
    }
    return record;
  });
}

export function isValidEmailAddress(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || clean.startsWith('-') || clean.includes('..') || clean.length > 254) return false;
  return EMAIL_REGEX.test(clean);
}

export function classifyAudienceSegment({ rubro = '', angulo = '', category = '', empresa = '' } = {}) {
  const text = `${rubro} ${angulo} ${category} ${empresa}`.toLowerCase();
  if (/\b(s\.?a\.?s\.?|s\.?r\.?l\.?|s\.?a\.?|sociedad|cooperativa|estatuto|igj)\b/.test(text)) {
    return 'Sociedades y Cooperativas';
  }
  if (/\b(monotribut|profesional|independiente|autonom|freelance|personas)\b/.test(text)) {
    return 'Monotributo y Profesionales';
  }
  return 'PyMEs, Comercios e Industrias';
}

export function runDataQualityChecks({
  localProspects = [],
  legacyPending = [],
  recoveredRows = [],
  publishedNews = [],
  crmRows = [],
} = {}) {
  const issues = [];
  const seenEmails = new Set();
  let duplicateEmails = 0;
  let invalidEmails = 0;
  let publicSectorRestricted = 0;
  let missingCompanyNames = 0;

  const inspectContact = (sourceName, row, emailField, companyField) => {
    const rawEmail = String(row?.[emailField] || '').trim().toLowerCase();
    const company = String(row?.[companyField] || '').trim();
    if (!company) {
      missingCompanyNames += 1;
      if (issues.length < 25) {
        issues.push({ severity: 'medium', source: sourceName, rule: 'NOT_NULL_COMPANY', detail: `Registro sin razón social (${rawEmail || 'sin email'})` });
      }
    }
    if (!isValidEmailAddress(rawEmail)) {
      invalidEmails += 1;
      if (issues.length < 25) {
        issues.push({ severity: 'high', source: sourceName, rule: 'VALID_EMAIL_FORMAT', detail: `Email inválido detectado: "${rawEmail || 'vacío'}" (${company || 'sin nombre'})` });
      }
      return;
    }
    const domain = rawEmail.split('@')[1] || '';
    if (PUBLIC_SECTOR_DOMAIN_REGEX.test(domain)) {
      publicSectorRestricted += 1;
      if (issues.length < 25) {
        issues.push({ severity: 'medium', source: sourceName, rule: 'B2B_DOMAIN_POLICY', detail: `Dominio estatal excluible de prospección comercial B2B: ${rawEmail}` });
      }
    }
    const dedupeKey = `${sourceName}:${rawEmail}`;
    if (seenEmails.has(dedupeKey)) {
      duplicateEmails += 1;
    } else {
      seenEmails.add(dedupeKey);
    }
  };

  localProspects.forEach(row => inspectContact('prospects.json', row, 'email', 'empresa'));
  legacyPending.forEach(row => inspectContact('base_pendiente_csv', row, 'email', 'empresa'));
  recoveredRows.forEach(row => inspectContact('recuperados_csv', row, 'email_actual', 'empresa'));
  crmRows.forEach(row => {
    if (!row.oportunidad_id || !row.estado) {
      issues.push({ severity: 'high', source: 'seguimiento.csv', rule: 'CRM_SCHEMA_INTEGRITY', detail: 'Oportunidad sin ID o estado válido' });
    }
  });

  let newsMissingSource = 0;
  publishedNews.forEach(article => {
    const firstUrl = article?.sources?.[0]?.url || '';
    if (!firstUrl.startsWith('https://')) {
      newsMissingSource += 1;
      issues.push({ severity: 'high', source: 'publishedNews.json', rule: 'VERIFIED_HTTPS_SOURCE', detail: `Nota sin fuente HTTPS verificada: ${article?.id || 'sin-id'}` });
    }
  });

  const totalInspected = localProspects.length + legacyPending.length + recoveredRows.length + publishedNews.length + crmRows.length;
  const totalAnomalies = invalidEmails + duplicateEmails + missingCompanyNames + newsMissingSource;
  const qualityScore = totalInspected > 0
    ? Math.max(0, Math.min(100, Number(((1 - totalAnomalies / totalInspected) * 100).toFixed(2))))
    : 100;

  return {
    totalInspected,
    qualityScore,
    passedHardAssertions: newsMissingSource === 0 && localProspects.every(p => isValidEmailAddress(p.email)),
    counters: {
      invalidEmails,
      duplicateEmails,
      publicSectorRestricted,
      missingCompanyNames,
      newsMissingSource,
    },
    sampleIssues: issues.slice(0, 15),
  };
}

export function buildBiWarehouseSnapshot({
  localProspects = [],
  localDraftStates = [],
  recoveredRows = [],
  legacyPending = [],
  campaignLog = [],
  dlqEntries = [],
  crmRows = [],
  publishedNews = [],
  instagramKits = [],
  generatedAt = new Date().toISOString(),
} = {}) {
  const draftStateByEmail = new Map(
    localDraftStates
      .filter(r => r.email)
      .map(r => [r.email.trim().toLowerCase(), r]),
  );

  // Dimensión unificada de cuentas (Single Source of Truth deduplicada por email canónico)
  const masterAccounts = new Map();

  for (const p of localProspects) {
    const email = String(p.email || '').trim().toLowerCase();
    if (!isValidEmailAddress(email)) continue;
    const draftInfo = draftStateByEmail.get(email);
    const stage = p.estado === 'enviado'
      ? 'contactado'
      : (draftInfo?.estado === 'BORRADOR' ? 'borrador_listo' : 'prospecto_verificado');

    masterAccounts.set(email, {
      accountId: p.id,
      empresa: p.empresa,
      email,
      barrio: p.barrio || 'CABA (General)',
      rubro: p.rubro || 'Servicios / Comercio',
      angulo: p.angulo || 'asesoramiento_general',
      segmento: classifyAudienceSegment(p),
      origen: 'Prospección Local CABA Sur',
      stage,
      privacyCompliance: 'Ley 25.326 Art. 27 (opt-out activo)',
    });
  }

  for (const rec of recoveredRows) {
    const email = String(rec.email_actual || '').trim().toLowerCase();
    if (!isValidEmailAddress(email)) continue;
    const enviado = String(rec.estado_reenvio || '').toUpperCase().startsWith('ENVIADO');
    if (masterAccounts.has(email)) {
      if (enviado) masterAccounts.get(email).stage = 'contactado';
      continue;
    }
    masterAccounts.set(email, {
      accountId: `REC-${masterAccounts.size + 1}`,
      empresa: rec.empresa,
      email,
      barrio: 'AMBA / Corporativo',
      rubro: 'Sociedades y PyMEs',
      angulo: 'sociedades_y_cumplimiento',
      segmento: classifyAudienceSegment({ empresa: rec.empresa, rubro: 'Sociedades' }),
      origen: rec.categoria === 'cambio_de_mail_respuesta' ? 'Respuesta de bandeja (cambio de contacto)' : 'Recuperación de rebote vía web oficial',
      stage: enviado ? 'contactado' : 'borrador_listo',
      privacyCompliance: 'Ley 25.326 Art. 27 + Decreto 1558/2001',
    });
  }

  let validLegacyB2B = 0;
  for (const leg of legacyPending) {
    const email = String(leg.email || '').trim().toLowerCase();
    if (!isValidEmailAddress(email)) continue;
    const domain = email.split('@')[1] || '';
    if (PUBLIC_SECTOR_DOMAIN_REGEX.test(domain)) continue;
    validLegacyB2B += 1;
    if (!masterAccounts.has(email)) {
      masterAccounts.set(email, {
        accountId: `LEG-${leg.id || validLegacyB2B}`,
        empresa: leg.empresa,
        email,
        barrio: 'Base Histórica Declarada',
        rubro: 'General',
        angulo: 'asesoramiento_general',
        segmento: classifyAudienceSegment({ empresa: leg.empresa }),
        origen: 'Base histórica en revisión de consentimiento',
        stage: 'backlog_historico',
        privacyCompliance: 'Requiere validación individual previa al envío',
      });
    }
  }

  const accounts = [...masterAccounts.values()];

  // Agregaciones dimensionales para BI
  const byBarrioMap = new Map();
  const byAngleMap = new Map();
  const bySegmentMap = new Map();
  const byStageMap = new Map();

  for (const acc of accounts) {
    byStageMap.set(acc.stage, (byStageMap.get(acc.stage) || 0) + 1);
    bySegmentMap.set(acc.segmento, (bySegmentMap.get(acc.segmento) || 0) + 1);
    if (acc.origen === 'Prospección Local CABA Sur') {
      byBarrioMap.set(acc.barrio, (byBarrioMap.get(acc.barrio) || 0) + 1);
      byAngleMap.set(acc.angulo, (byAngleMap.get(acc.angulo) || 0) + 1);
    }
  }

  // Embudo comercial (Funnel)
  const contactedSet = new Set([
    ...accounts.filter(a => a.stage === 'contactado').map(a => a.email),
    ...campaignLog.filter(l => l.status === 'ok' && l.email).map(l => String(l.email).trim().toLowerCase()),
  ]);
  const uniqueContacted = contactedSet.size;
  const draftsReady = accounts.filter(a => a.stage === 'borrador_listo').length;
  const activeConversations = crmRows.filter(r => ['consulta', 'conversacion', 'reunion'].includes((r.estado || '').toLowerCase())).length;
  const proposalsSent = crmRows.filter(r => (r.estado || '').toLowerCase() === 'propuesta').length;
  const closedClients = crmRows.filter(r => (r.estado || '').toLowerCase() === 'cliente').length;

  // Cobertura editorial & RAG readiness
  const newsByCategory = {};
  for (const item of publishedNews) {
    const cat = item.category || 'General';
    newsByCategory[cat] = (newsByCategory[cat] || 0) + 1;
  }

  const quality = runDataQualityChecks({
    localProspects,
    legacyPending,
    recoveredRows,
    publishedNews,
    crmRows,
  });

  const toSortedArray = map => [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  return {
    schemaVersion: '1.0.0',
    generatedAt,
    ssotSummary: {
      totalUniqueAccounts: accounts.length,
      verifiedLocalAccounts: localProspects.length,
      recoveredBounceAccounts: recoveredRows.length,
      cleanHistoricalBacklog: validLegacyB2B,
      dlqPendingCount: dlqEntries.length,
      crmTrackedOpportunities: crmRows.length,
    },
    funnel: [
      { step: '1. Universo SSOT Depurado', count: accounts.length, note: 'Cuentas B2B únicas deduplicadas y filtradas por calidad/dominio' },
      { step: '2. Prospectos Locales + Recuperados Activos', count: localProspects.length + recoveredRows.length, note: 'Comuna 4/5 + rebotes corregidos con fuente web verificada' },
      { step: '3. Borradores Personalizados Listos', count: draftsReady, note: 'Pre-aprobados con ángulo contable por rubro' },
      { step: '4. Contactados Efectivos (Email B2B)', count: uniqueContacted, note: 'Envíos confirmados con trazabilidad e idempotencia' },
      { step: '5. Consultas / Conversaciones CRM', count: activeConversations, note: 'Registradas en marketing/seguimiento.csv' },
      { step: '6. Propuestas & Clientes Confirmados', count: proposalsSent + closedClients, note: `${proposalsSent} propuestas · ${closedClients} clientes cerrados` },
    ],
    dimensions: {
      localByBarrio: toSortedArray(byBarrioMap),
      localByAngle: toSortedArray(byAngleMap),
      universeBySegment: toSortedArray(bySegmentMap),
      universeByStage: toSortedArray(byStageMap),
    },
    contentAndAiReadiness: {
      publishedArticlesCount: publishedNews.length,
      instagramKitsCount: instagramKits.length,
      articlesByCategory: newsByCategory,
      ragGroundingReady: publishedNews.length > 0 && quality.counters.newsMissingSource === 0,
    },
    dataQuality: quality,
    governance: {
      lawCompliance: 'Ley 25.326 (Protección de Datos Personales Argentina) · Art. 27 & Decreto 1558/2001',
      securityControls: [
        'Deduplicación determinística por clave canónica de email',
        'Exclusión automática de emails malformados y dominios gubernamentales (.gob.ar) del backlog B2B',
        'Separación estricta entre contactos verificados públicamente y base histórica sin constancia individual',
        'Sin almacenamiento de claves fiscales ni PII sensible en frontend',
      ],
    },
  };
}
