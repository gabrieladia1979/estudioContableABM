import { serviceDetails } from '../data/serviceDetails';
import publishedNews from '../data/publishedNews.json';

/**
 * Motor de Contexto Estructurado y Triaje Contable (RAG Grounding Layer)
 * Recupera únicamente servicios verificados de `serviceDetails.js` y notas
 * oficiales publicadas en `publishedNews.json` para orientar al visitante
 * sin inventar honorarios, ahorros fiscales ni plazos no respaldados.
 */

const TOPIC_TO_SERVICE_IDS = {
  general: ['asesoramiento-tributario', 'personas'],
  monotributo: ['monotributo', 'personas'],
  arca: ['intimaciones-arca', 'asesoramiento-tributario'],
  pymes: ['pymes', 'sueldos', 'contabilidad-balances'],
  sociedad: ['crear-sociedad', 'empresas-sociedades'],
};

const TOPIC_TO_NEWS_CATEGORIES = {
  general: ['Impuestos', 'Actualidad'],
  monotributo: ['Monotributo', 'Finanzas'],
  arca: ['Impuestos', 'Actualidad'],
  pymes: ['Pymes', 'Sueldos', 'Contabilidad', 'Impuestos'],
  sociedad: ['Sociedades', 'Contabilidad'],
};

const TRIAGE_FIELDS_BY_TOPIC = {
  general: [
    { key: 'actividad', label: 'Rubro o actividad', placeholder: 'Ej.: Servicios profesionales, comercio minorista…' },
    { key: 'objetivo', label: 'Qué necesitás revisar', placeholder: 'Ej.: Ordenar impuestos o iniciar actividad' },
  ],
  monotributo: [
    { key: 'actividad', label: 'Tu actividad o profesión', placeholder: 'Ej.: Diseño gráfico, programación, local…' },
    { key: 'situacion', label: 'Situación actual', placeholder: 'Ej.: Por darme de alta / Ya inscripto categoría C' },
  ],
  arca: [
    { key: 'motivo', label: 'Motivo del aviso (sin claves)', placeholder: 'Ej.: Requerimiento electrónico / Falta de presentación' },
    { key: 'vencimiento', label: 'Fecha de vencimiento indicada', placeholder: 'Ej.: 20/12/2026 o "No indica plazo"' },
  ],
  pymes: [
    { key: 'actividad', label: 'Rubro de la empresa / comercio', placeholder: 'Ej.: Distribuidora, e-commerce Mercado Libre, taller…' },
    { key: 'equipo', label: 'Necesidad principal / equipo', placeholder: 'Ej.: IVA + IIBB Convenio + 4 empleados en F.931' },
  ],
  sociedad: [
    { key: 'actividad', label: 'Actividad del proyecto', placeholder: 'Ej.: Agencia de software, logística, gastronomía…' },
    { key: 'estructura', label: 'Cantidad de socios y jurisdicción', placeholder: 'Ej.: 2 socios en CABA (evaluando SRL o SAS)' },
  ],
};

export function getGroundedConsultationContext(topicId = 'general') {
  const serviceIds = TOPIC_TO_SERVICE_IDS[topicId] || TOPIC_TO_SERVICE_IDS.general;
  const matchedServices = serviceDetails.filter(s => serviceIds.includes(s.id));
  const primaryService = matchedServices[0] || serviceDetails[0];

  const allowedCategories = new Set(TOPIC_TO_NEWS_CATEGORIES[topicId] || TOPIC_TO_NEWS_CATEGORIES.general);
  const relatedNews = (Array.isArray(publishedNews) ? publishedNews : [])
    .filter(item => allowedCategories.has(item.category) && item.sources?.[0]?.url)
    .slice(0, 2)
    .map(item => ({
      id: item.id,
      slug: item.slug || item.id,
      title: item.title,
      category: item.category,
      sourceTitle: item.sources[0].title,
      sourceDate: item.sources[0].date,
    }));

  const checklist = (primaryService?.items || []).slice(0, 4);

  return {
    topicId,
    serviceTitle: primaryService?.title || 'Asesoramiento contable',
    serviceFit: primaryService?.fit || '',
    checklist,
    relatedNews,
    triageFields: TRIAGE_FIELDS_BY_TOPIC[topicId] || TRIAGE_FIELDS_BY_TOPIC.general,
  };
}

export function buildQualifiedMessage(topic, answers = {}, utmSource = '') {
  const clean = key => String(answers[key] || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
  const safeUtm = String(utmSource || '').replace(/[^\w.\-\s]/g, '').trim().slice(0, 40);
  const utmTag = safeUtm ? ` (Origen: ${safeUtm})` : '';

  switch (topic?.id) {
    case 'monotributo': {
      const act = clean('actividad');
      const sit = clean('situacion');
      if (!act && !sit) return topic.message;
      return `Hola Alejandra, quisiera consultar por Monotributo en ABM${utmTag}. Mi actividad es ${act || '[por confirmar]'} y mi situación actual es: ${sit || '[por revisar en consulta]'}.`;
    }
    case 'arca': {
      const mot = clean('motivo');
      const venc = clean('vencimiento');
      if (!mot && !venc) return topic.message;
      return `Hola Alejandra, recibí una comunicación de ARCA y quisiera revisarla con ABM${utmTag}. Asunto: ${mot || '[por detallar]'}. Plazo/vencimiento informado: ${venc || 'a confirmar'}.`;
    }
    case 'pymes': {
      const act = clean('actividad');
      const eq = clean('equipo');
      if (!act && !eq) return topic.message;
      return `Hola Alejandra, nos comunicamos por nuestra pyme/comercio${utmTag}. Rubro: ${act || '[por detallar]'}. Necesitamos acompañamiento en: ${eq || 'impuestos, contabilidad o sueldos'}.`;
    }
    case 'sociedad': {
      const act = clean('actividad');
      const est = clean('estructura');
      if (!act && !est) return topic.message;
      return `Hola Alejandra, queremos consultar por constitución/gestión societaria en ABM${utmTag}. Proyecto: ${act || '[por detallar]'}. Socios y jurisdicción: ${est || '[a definir]'}.`;
    }
    default: {
      const act = clean('actividad');
      const obj = clean('objetivo');
      if (!act && !obj) return topic?.message || 'Hola Alejandra, quisiera hacer una consulta con ABM Estudio Contable.';
      return `Hola Alejandra, quisiera hacer una consulta con ABM Estudio Contable${utmTag}. Actividad: ${act || '[por detallar]'}. Consulta principal: ${obj || '[a conversar]'}.`;
    }
  }
}
