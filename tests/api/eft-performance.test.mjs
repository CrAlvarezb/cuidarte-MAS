// Suite de RENDIMIENTO de la iteración EFT - umbrales del ERS v2.0 (NFR-PERF)
// NFR-PERF-1: operaciones CRUD simples < 300 ms bajo carga normal (se mide el p95).
// NFR-PERF-3: 200 usuarios concurrentes sin errores (p95 < 2 s como criterio del plan).
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { request, login, waitForApi, uniqueSuffix } from "./helpers.mjs";

const UMBRAL_CRUD_MS = 300;
const MUESTRAS = Number(process.env.PERF_SAMPLES || 10);
const CONCURRENTES = Number(process.env.PERF_USERS || 200);

function rutAleatorio() {
  const n = Math.floor(10000000 + Math.random() * 8999999);
  let s = 1;
  let m = 0;
  for (let t = n; t; t = Math.floor(t / 10)) s = (s + (t % 10) * (9 - (m++ % 6))) % 11;
  return `${n}-${s ? s - 1 : "K"}`;
}

function p95(valores) {
  const s = [...valores].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}

async function medir(fn, n = MUESTRAS) {
  const tiempos = [];
  for (let i = 0; i < n; i++) {
    const r = await fn(i);
    assert.ok(r.status < 500, `HTTP ${r.status}: ${r.text?.slice(0, 120)}`);
    tiempos.push(r.elapsedMs);
  }
  return { p95: p95(tiempos), prom: tiempos.reduce((a, b) => a + b, 0) / tiempos.length };
}

let medico;
let examenId;
before(async () => {
  await waitForApi();
  medico = await login("medico");
  const ex = await request("POST", "/examenes", { token: medico, body: { tipo_examen_medico_id: 1, paciente_id: 3, diagnosis: "Perf EFT" } });
  examenId = ex.data.id ?? ex.data.examen?.id;
});

describe("NFR-PERF-1 Operaciones CRUD simples < 300 ms", () => {
  test("CP-E57 [NFR-PERF-1] GET /pacientes/:id (leer ficha) p95 < 300 ms", async () => {
    const m = await medir(() => request("GET", "/pacientes/1", { token: medico }));
    console.log(`  p95=${m.p95.toFixed(0)} ms prom=${m.prom.toFixed(0)} ms`);
    assert.ok(m.p95 < UMBRAL_CRUD_MS, `p95 ${m.p95.toFixed(0)} ms`);
  });

  test("CP-E58 [NFR-PERF-1] POST /pacientes (crear ficha) p95 < 300 ms", async () => {
    const m = await medir(async () => {
      const r = await request("POST", "/pacientes", {
        token: medico,
        body: { rut: rutAleatorio(), primer_nombre: "Perf", apellido_paterno: "EFT", fecha_nacimiento: "1950-01-01", sexo: "M", email: `perf_${uniqueSuffix()}@test.cl` },
      });
      assert.equal(r.status, 201, r.text);
      return r;
    });
    console.log(`  p95=${m.p95.toFixed(0)} ms prom=${m.prom.toFixed(0)} ms`);
    assert.ok(m.p95 < UMBRAL_CRUD_MS, `p95 ${m.p95.toFixed(0)} ms`);
  });

  test("CP-E59 [NFR-PERF-1] GET /examenes/paciente/:id (exámenes del paciente) p95 < 300 ms", async () => {
    const m = await medir(() => request("GET", "/examenes/paciente/1", { token: medico }));
    console.log(`  p95=${m.p95.toFixed(0)} ms prom=${m.prom.toFixed(0)} ms`);
    assert.ok(m.p95 < UMBRAL_CRUD_MS, `p95 ${m.p95.toFixed(0)} ms`);
  });

  test("CP-E60 [NFR-PERF-1] GET /pacientes (listado) p95 < 300 ms", async () => {
    const m = await medir(() => request("GET", "/pacientes", { token: medico }), 3);
    console.log(`  p95=${m.p95.toFixed(0)} ms prom=${m.prom.toFixed(0)} ms`);
    assert.ok(m.p95 < UMBRAL_CRUD_MS, `p95 ${m.p95.toFixed(0)} ms (retardo artificial de 5 s)`);
  });

  test("CP-E61 [NFR-PERF-1] PUT /examenes/:id (editar examen) p95 < 300 ms", async () => {
    const m = await medir(() => request("PUT", `/examenes/${examenId}`, { token: medico, body: { notas: "perf" } }), 3);
    console.log(`  p95=${m.p95.toFixed(0)} ms prom=${m.prom.toFixed(0)} ms`);
    assert.ok(m.p95 < UMBRAL_CRUD_MS, `p95 ${m.p95.toFixed(0)} ms (retardo artificial de 5 s)`);
  });
});

describe("NFR-PERF-3 Concurrencia (200 usuarios)", () => {
  async function rafaga(path) {
    const t0 = performance.now();
    const res = await Promise.all(Array.from({ length: CONCURRENTES }, () => request("GET", path, { token: medico }).catch((e) => ({ status: 0, elapsedMs: 0, e }))));
    const total = performance.now() - t0;
    const errores = res.filter((r) => r.status !== 200).length;
    const p = p95(res.map((r) => r.elapsedMs));
    console.log(`  ${CONCURRENTES} solicitudes simultáneas a ${path}: errores=${errores} p95=${p.toFixed(0)} ms total=${total.toFixed(0)} ms`);
    return { errores, p };
  }

  test("CP-E62 [NFR-PERF-3] 200 usuarios concurrentes leen una ficha: 0 errores y p95 < 2 s", async () => {
    const { errores, p } = await rafaga("/pacientes/1");
    assert.equal(errores, 0, `${errores} errores`);
    assert.ok(p < 2000, `p95 ${p.toFixed(0)} ms`);
  });

  test("CP-E63 [NFR-PERF-3] 200 usuarios concurrentes listan pacientes: 0 errores y p95 < 2 s", async () => {
    const { errores, p } = await rafaga("/pacientes");
    assert.equal(errores, 0, `${errores} errores`);
    assert.ok(p < 2000, `p95 ${p.toFixed(0)} ms`);
  });
});
