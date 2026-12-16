# Guía de Entrevista Técnica: ABM Estudio Contable como Caso Real de BI, Automatización & IA

Esta guía conecta cada eje de los puestos **AI Automation Engineer**, **Data Engineer** y **Analista de Business Intelligence y Automatizaciones** con código real implementado en este repositorio.

---

## 1. Mapa Rápido: Qué contar de ABM según cada requisito del aviso

| Eje de la entrevista | Qué implementaste en ABM | Archivos clave para citar |
| --- | --- | --- |
| **Agentes / LLMs con Structured Output y Anti-Alucinación** | Pipeline que extrae normativa oficial de ARCA / Consejo CABA / Blog del Contador, inyecta evidencia curada, fuerza JSON Schema estricto (`articleSchema`, `instagramKitSchema`), bloquea *prompt injection* y valida longitudes antes de persistir. | `server/news-ai.mjs`, `server/instagram-kits.mjs` |
| **Resiliencia y Error Handling (sin frenar la operación)** | Reintentos con **Backoff Exponencial + Jitter** para `408/425/429/5xx` y red con `AbortSignal.timeout` fresco por intento, **Circuit Breaker**, **Dead Letter Queue** idempotente por clave, alertas por webhook y **degradación elegante** (`lastGood` cache en cotizaciones BCRA + motor editorial determinístico si cae el LLM). | `server/resilience.mjs`, `server/news-ai.mjs`, `server/instagram-kits.mjs`, `server/market-data.mjs` |
| **Orquestación Cloud (equivalente en código a n8n / Make / Airflow)** | Crons automáticos en GitHub Actions + Google Apps Script serverless + Netlify Functions. Si preguntan por **n8n o Make**, explicá que ya orquestaste triggers cron, webhooks, transformaciones e idempotencia en código y que pasar esa lógica a nodos visuales es directo. | `.github/workflows/news-sync.yml`, `.github/workflows/marketing-content.yml`, `outreach/google-apps-script-gmail.js` |
| **Fuente Única de Verdad (SSOT) & ETL** | Pipeline ETL (en Python y Node.js) que consolida múltiples CSVs dispersos (`base_pendiente_de_envio`, `recuperados_rebotes`, `contactos_nuevos_estado`), `prospects.json`, logs SMTP, DLQ y CRM (`seguimiento.csv`) en un único snapshot dimensional auditado (`src/data/biSnapshot.json`). | `scripts/bi_etl_pipeline.py`, `server/bi-warehouse.mjs`, `src/data/biSnapshot.json` |
| **Calidad de Datos & Unit Testing** | Tests automáticos que validan cotizaciones (rechazan precios `<= 0` o fechas como `2026-02-30`), limpieza de emails malformados (ej. `-@gmail.com`) y bloqueo de IDs duplicados o importes `$0` antes de entrar al tablero. | `server/bi-resilience.test.mjs`, `scripts/test_bi_etl.py`, `server/market-data.test.mjs` |
| **Backoffice Contable & Marketplaces** | Conciliador continuo que cruza ventas de **Mercado Libre / Tiendanube** contra **Mis Comprobantes Emitidos (ARCA)**, detecta cobros sin factura, diferencias de percepción/envío y Notas de Crédito pendientes por ventas canceladas. | `src/utils/backofficeReconciler.js`, `src/components/BiOperationsTab.jsx` |
| **Preparar Datos para IA (RAG Grounding)** | Capa de *grounding* que cruza el motivo de consulta del cliente contra el catálogo real de servicios (`serviceDetails.js`) y noticias verificadas con fuente HTTPS (`publishedNews.json`), armando el triaje para WhatsApp sin inventar honorarios ni promesas fiscales. | `src/utils/consultationGrounding.js`, `src/components/sections/ContactForm.jsx` |
| **Seguridad & Ley 25.326 (Datos Personales)** | Auditoría OWASP ASVS, cookies `HttpOnly; Secure; SameSite=Strict`, comparación `timingSafeEqual`, whitelist anti-SSRF, exclusión automática de dominios `.gob.ar` en prospección B2B y cláusula expresa de retiro/bloqueo por **Ley 25.326 Art. 27**. | `docs/security-audit-2026-10-27.md`, `server/editor-security.mjs`, `outreach/README.md` |

---

## 2. Guion de Respuestas Cortas (Formato STAR para la entrevista)

### A. "¿Cómo garantizás que una automatización no se rompa o duplique datos si falla una API?"
> *"En el proyecto de ABM Estudio Contable implementé una librería de resiliencia (`server/resilience.mjs`) con tres capas: primero, reintentos con **backoff exponencial y jitter** solo para errores transitorios (`408/425/429/5xx`, timeouts de red con `AbortSignal` fresco por intento), cortando inmediato en errores `4xx` definitivos. Segundo, un **Circuit Breaker** y **degradación elegante** (si cae la API del BCRA devolvemos el último valor válido marcado como `stale`, y si cae la API de OpenAI/Gemini en noticias o Instagram pasamos a un motor determinístico). Tercero, una **Dead Letter Queue** indexada por clave de idempotencia y alertas operativas por webhook."*

### B. "¿Cómo asegurás la calidad de los datos antes de que lleguen a un tablero o a Dirección?"
> *"Con reglas duras de validación en la ingesta y tests unitarios. Por ejemplo, al unificar las bases comerciales de ABM en una Fuente Única de Verdad (`bi_etl_pipeline.py`), el ETL consolidó **7.139 cuentas únicas** con un **Data Quality Score del 97.76%**, frenando automáticamente 57 emails corruptos y separando 187 dominios estatales `.gob.ar`. Y en el módulo de conciliación contable (`backofficeReconciler.js`), cualquier operación de Mercado Libre con monto `<= 0` o `operacion_id` duplicado se bloquea en una lista de anomalías antes de sumar a la facturación."*

### C. "¿Usaste n8n o Make?"
> *"No los operé en producción todavía, pero orquesté flujos completos equivalentes en código: crons programados en GitHub Actions, serverless en Google Apps Script y Netlify Functions, webhooks, manejo de errores y consumo de APIs REST con JSON Schema. Como la lógica de triggers, nodos, reintentos y transformación ya la diseño en Python y Node, adaptarme a la interfaz visual de n8n o Make me toma días."*

### D. "¿Cómo preparás datos para un agente o asistente de IA sin que alucine?"
> *"Separando el dato curado de la generación. En ABM, el generador de notas (`news-ai.mjs`) nunca inventa normativa: primero un scraper con whitelist estricta de hosts extrae el texto oficial de ARCA o Consejo CABA, se lo pasa al modelo como dato externo no confiable con `tools` deshabilitadas y JSON Schema estricto, y se exige validación humana y fuente HTTPS. En el contacto público (`consultationGrounding.js`), vinculamos cada consulta con los servicios reales y notas ya verificadas para armar un resumen estructurado sin inventar precios ni plazos."*
