// Suite de la ITERACIÓN EFT (examen transversal) - Cuidarte+ según ERS v2.0
// Cada caso se identifica como CP-Exx [requisito ERS] y afirma el comportamiento
// que el ERS v2.0 exige. Una prueba que FALLA es un incidente de esta iteración.
// Caja negra contra la API; los casos marcados "BD" consultan PostgreSQL en modo
// solo lectura (docker exec) para verificar almacenamiento, cifrado y borrado lógico.
// El código de la aplicación NO se modifica.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { API_URL, request, login, waitForApi, uniqueSuffix, signJwt } from "./helpers.mjs";

const PG_CONTAINER = process.env.PG_CONTAINER || "cuidarteplus-postgres-ev";
const LEAKED_JWT_SECRET = "0d1d8132f0fde5beabb417b434ff10f1cae8635a461686b0f46ac9c2bbfbd0e8";
const PDF_MIN = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PNG_MIN = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex"
);

let dbDisponible = false;
function sql(query) {
  return execFileSync("docker", ["exec", PG_CONTAINER, "psql", "-U", "postgres", "-d", "cuidarteplus", "-Atc", query], {
    encoding: "utf8",
  }).trim();
}

function decodeJwt(token) {
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
}

async function upload(token, campos, archivo) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(campos)) fd.append(k, String(v));
  if (archivo) fd.append("documento", new Blob([archivo.buffer], { type: archivo.type }), archivo.name);
  const t0 = performance.now();
  const res = await fetch(`${API_URL}/documentos`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: fd,
  });
  const elapsedMs = performance.now() - t0;
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, text, elapsedMs };
}

function rutAleatorio() {
  const n = Math.floor(10000000 + Math.random() * 8999999);
  let s = 1;
  let m = 0;
  let t = n;
  for (; t; t = Math.floor(t / 10)) s = (s + (t % 10) * (9 - (m++ % 6))) % 11;
  return `${n}-${s ? s - 1 : "K"}`;
}

async function crearPaciente(token, extra = {}) {
  const res = await request("POST", "/pacientes", {
    token,
    body: {
      rut: rutAleatorio(),
      primer_nombre: "Iteracion",
      apellido_paterno: "EFT",
      fecha_nacimiento: "1950-05-10",
      sexo: "F",
      email: `eft_${uniqueSuffix()}@test.cl`,
      ...extra,
    },
  });
  return res;
}

async function crearUsuario(rolId = 3) {
  const s = uniqueSuffix();
  const res = await request("POST", "/usuarios", {
    token: await login("admin"),
    body: { nombre_usuario: `eft_${s}`, contrasena_hash: "Cuidarte+2026!", correo: `eft_${s}@test.cl`, rol_id: rolId },
  });
  assert.equal(res.status, 201, `precondición: crear usuario (${res.text})`);
  return res.data;
}

// Datos compartidos creados por los casos (paciente propio del usuario "paciente" = id 1)
const ctx = {};

before(async () => {
  await waitForApi();
  try {
    sql("SELECT 1");
    dbDisponible = true;
  } catch {
    dbDisponible = false;
  }
  // Examen + documento del paciente semilla (id 1, usuario "paciente") para RF-4
  const medico = await login("medico");
  const ex = await request("POST", "/examenes", {
    token: medico,
    body: { tipo_examen_medico_id: 1, paciente_id: 1, diagnosis: "Control EFT", observaciones: "Iteración EFT" },
  });
  assert.equal(ex.status, 201, `precondición: examen del paciente 1 (${ex.text})`);
  ctx.examenPaciente1 = ex.data.id ?? ex.data.examen?.id;
  const doc = await upload(medico, { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
    buffer: PDF_MIN, type: "application/pdf", name: "hemograma_eft.pdf",
  });
  assert.equal(doc.status, 201, `precondición: documento del paciente 1 (${doc.text})`);
  ctx.docPaciente1 = doc.data.documento.id;
  ctx.uploadMs = doc.elapsedMs;
});

describe("RF-1 Autenticación y sesión", () => {
  test("CP-E01 [RF-1.1] Login con nombre_usuario y contraseña entrega un JWT", async () => {
    const res = await request("POST", "/autenticacion/login", { body: { nombre_usuario: "medico", password: "medico" } });
    assert.equal(res.status, 200);
    assert.match(res.data.token, /^[\w-]+\.[\w-]+\.[\w-]+$/);
  });

  test("CP-E02 [RF-1.2] Logout invalida la sesión (el token deja de ser aceptado)", async () => {
    const tk = (await request("POST", "/autenticacion/login", { body: { nombre_usuario: "medico", password: "medico" } })).data.token;
    const out = await request("POST", "/autenticacion/logout", { token: tk });
    assert.ok([200, 204].includes(out.status), `No existe endpoint de logout (HTTP ${out.status})`);
    const despues = await request("GET", "/pacientes/1", { token: tk });
    assert.equal(despues.status, 401, "El token sigue siendo válido después del logout");
  });

  test("CP-E03 [3.1.2] Existe renovación de sesión con refresh token", async () => {
    const res = await request("POST", "/autenticacion/refresh", { body: { refresh_token: "x" } });
    assert.notEqual(res.status, 404, "No existe endpoint de refresh token (HTTP 404)");
  });

  test("CP-E04 [NFR-SEG-9] El JWT de acceso es de corta vigencia (≤ 15 min)", async () => {
    const tk = await login("paciente");
    const { iat, exp } = decodeJwt(tk);
    const minutos = (exp - iat) / 60;
    assert.ok(minutos <= 15, `El token dura ${minutos} minutos`);
  });
});

describe("RF-2 Registro y gestión de usuarios y pacientes", () => {
  test("CP-E05 [RF-2.1] El registro rápido asigna el rol paciente por defecto", async () => {
    const s = uniqueSuffix();
    const pass = "Cuidarte+2026!";
    const reg = await request("POST", "/autenticacion/registro", {
      body: { nombre_usuario: `reg_${s}`, password: pass, correo: `reg_${s}@test.cl` },
    });
    assert.equal(reg.status, 201, reg.text);
    const lg = await request("POST", "/autenticacion/login", { body: { nombre_usuario: `reg_${s}`, password: pass } });
    assert.equal(decodeJwt(lg.data.token).rolNombre, "paciente");
  });

  test("CP-E06 [Restricción 2.4] Rechaza contraseña de 9 caracteres (mínimo 12)", async () => {
    const s = uniqueSuffix();
    const res = await request("POST", "/autenticacion/registro", {
      body: { nombre_usuario: `pw_${s}`, password: "Clave123!", correo: `pw_${s}@test.cl` },
    });
    assert.equal(res.status, 400, `Se aceptó 'Clave123!' (9 caracteres) con HTTP ${res.status}`);
  });

  test("CP-E07 [Restricción 2.4] Rechaza contraseña de 12 caracteres sin mayúscula, número ni símbolo", async () => {
    const s = uniqueSuffix();
    const res = await request("POST", "/autenticacion/registro", {
      body: { nombre_usuario: `pw_${s}`, password: "abcdefghijkl", correo: `pw_${s}@test.cl` },
    });
    assert.equal(res.status, 400, `Se aceptó 'abcdefghijkl' con HTTP ${res.status}`);
  });

  test("CP-E08 [RF-2.2] El médico busca un paciente por RUT", async () => {
    const res = await request("GET", "/pacientes/buscar/rut/11111111-1", { token: await login("medico") });
    assert.equal(res.status, 200);
    assert.equal(res.data.rut ?? res.data.paciente?.rut, "11111111-1");
  });

  test("CP-E09 [RF-2.2 · NFR-SEG-4] La búsqueda por RUT exige autenticación", async () => {
    const res = await request("GET", "/pacientes/buscar/rut/11111111-1");
    assert.equal(res.status, 401, `Ficha devuelta sin token (HTTP ${res.status})`);
  });

  test("CP-E10 [RF-2.2 · RB-1] Un paciente no puede buscar a otros pacientes por RUT", async () => {
    const res = await request("GET", "/pacientes/buscar/rut/16789456-K", { token: await login("paciente") });
    assert.equal(res.status, 403, `El paciente obtuvo la ficha de otro paciente (HTTP ${res.status})`);
  });

  test("CP-E11 [RF-2.3] El médico registra un paciente", async () => {
    const res = await crearPaciente(await login("medico"));
    assert.equal(res.status, 201, res.text);
    ctx.pacienteNuevo = res.data.id ?? res.data.paciente?.id;
  });

  test("CP-E12 [RF-2.4] El médico edita el registro de un paciente", async () => {
    const res = await request("PUT", `/pacientes/${ctx.pacienteNuevo}`, {
      token: await login("medico"),
      body: { telefono: "+56912345678", direccion: "Av. Siempre Viva 742" },
    });
    assert.equal(res.status, 200, res.text);
  });

  test("CP-E13 [RF-2.5 · RB-3] El médico visualiza la ficha de cualquier paciente", async () => {
    const res = await request("GET", "/pacientes/2", { token: await login("medico") });
    assert.equal(res.status, 200);
  });

  test("CP-E14 [RF-2.6] El administrador lista los usuarios registrados", async () => {
    const res = await request("GET", "/usuarios", { token: await login("admin") });
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data) ? res.data.length : res.data.usuarios?.length);
  });

  test("CP-E15 [RF-2.6] Un médico no puede listar los usuarios de la plataforma", async () => {
    const res = await request("GET", "/usuarios", { token: await login("medico") });
    assert.equal(res.status, 403, `El médico listó usuarios (HTTP ${res.status})`);
  });

  test("CP-E16 [RF-2.7] El administrador edita un usuario y le cambia el rol", async () => {
    const u = await crearUsuario(3);
    const res = await request("PUT", `/usuarios/${u.id}`, { token: await login("admin"), body: { correo: `edit_${uniqueSuffix()}@test.cl`, rol_id: 2 } });
    assert.equal(res.status, 200, res.text);
    if (dbDisponible) {
      const rol = sql(`SELECT r.nombre FROM usuario_roles ur JOIN roles r ON r.id=ur.rol_id WHERE ur.usuario_id=${Number(u.id)}`);
      assert.match(rol, /medico/, `El rol no cambió (quedó: ${rol})`);
    }
  });

  test("CP-E17 [RF-2.7] Un médico no puede cambiar el rol de otro usuario", async () => {
    const u = await crearUsuario(3);
    const res = await request("PUT", `/usuarios/${u.id}`, { token: await login("medico"), body: { correo: `x_${uniqueSuffix()}@test.cl`, rol_id: 1 } });
    assert.equal(res.status, 403, `El médico modificó al usuario (HTTP ${res.status})`);
  });

  test("CP-E18 [RF-2.8] El administrador elimina un usuario", async () => {
    const u = await crearUsuario(3);
    const res = await request("DELETE", `/usuarios/${u.id}`, { token: await login("admin") });
    const sigue = dbDisponible ? Number(sql(`SELECT count(*) FROM usuarios WHERE id=${Number(u.id)}`)) : null;
    assert.ok([200, 204].includes(res.status), `HTTP ${res.status}${sigue === 0 ? " aunque el usuario sí se borró" : ""}: ${res.text.slice(0, 110)}`);
  });

  test("CP-E19 [RF-2.8 · NFR-SEG-4] Eliminar usuarios exige rol administrador (médico → 403)", async () => {
    const u = await crearUsuario(3);
    const res = await request("DELETE", `/usuarios/${u.id}`, { token: await login("medico") });
    const sigue = dbDisponible ? Number(sql(`SELECT count(*) FROM usuarios WHERE id=${Number(u.id)}`)) : null;
    assert.equal(res.status, 403, `Sin control de rol: HTTP ${res.status}${sigue === 0 ? " y el usuario fue borrado de la BD" : ""}`);
  });
});

describe("RF-3 Gestión de exámenes médicos", () => {
  test("CP-E20 [RF-3.1] El médico registra un examen para un paciente", async () => {
    const res = await request("POST", "/examenes", {
      token: await login("medico"),
      body: { tipo_examen_medico_id: 2, paciente_id: ctx.pacienteNuevo || 2, diagnosis: "Perfil lipídico", tratamiento: "Dieta" },
    });
    assert.equal(res.status, 201, res.text);
    ctx.examenNuevo = res.data.id ?? res.data.examen?.id;
  });

  test("CP-E21 [RF-3.1] Registrar un examen sin tipo responde 400 (validación)", async () => {
    const res = await request("POST", "/examenes", { token: await login("medico"), body: { paciente_id: 1 } });
    assert.equal(res.status, 400);
  });

  test("CP-E22 [RF-3.2] El médico edita los datos del examen", async () => {
    const res = await request("PUT", `/examenes/${ctx.examenNuevo}`, {
      token: await login("medico"),
      body: { observaciones: "Editado en iteración EFT" },
    });
    assert.equal(res.status, 200, res.text);
  });

  test("CP-E23 [RF-3.3] El médico puede eliminar un examen", async () => {
    const res = await request("DELETE", `/examenes/${ctx.examenNuevo}`, { token: await login("medico") });
    assert.ok([200, 204].includes(res.status), `El médico no puede eliminar exámenes (HTTP ${res.status})`);
  });

  test("CP-E24 [RF-3.3 criterio] La eliminación de exámenes es lógica (el registro se conserva) · BD", async (t) => {
    if (!dbDisponible) return t.skip("sin acceso a la BD");
    const admin = await login("admin");
    const ex = await request("POST", "/examenes", { token: await login("medico"), body: { tipo_examen_medico_id: 3, paciente_id: 2 } });
    assert.equal(ex.status, 201, ex.text);
    const id = Number(ex.data.id ?? ex.data.examen?.id);
    const del = await request("DELETE", `/examenes/${id}`, { token: admin });
    assert.ok([200, 204].includes(del.status), del.text);
    const quedan = Number(sql(`SELECT count(*) FROM examen_medico WHERE id=${id}`));
    assert.equal(quedan, 1, "El examen se borró físicamente de la base de datos (DELETE FROM)");
  });

  test("CP-E25 [RF-3.1] Examen con paciente inexistente responde 400/404 (no 500)", async () => {
    const res = await request("POST", "/examenes", { token: await login("medico"), body: { tipo_examen_medico_id: 1, paciente_id: 999999 } });
    assert.ok([400, 404, 422].includes(res.status), `HTTP ${res.status}: ${res.text.slice(0, 140)}`);
  });
});

describe("RF-4 Visualización y documentos médicos", () => {
  test("CP-E26 [RF-4.1] El paciente visualiza sus exámenes", async () => {
    const res = await request("GET", "/examenes/paciente/1", { token: await login("paciente") });
    assert.equal(res.status, 200);
    const lista = Array.isArray(res.data) ? res.data : res.data.examenes || [];
    assert.ok(lista.some((e) => Number(e.id) === Number(ctx.examenPaciente1)), "No aparece el examen recién registrado");
  });

  test("CP-E27 [RF-4.2] El paciente descarga el documento de su propio examen", async () => {
    const tk = await login("paciente");
    const res = await fetch(`${API_URL}/documentos/${ctx.docPaciente1}`, { headers: { Authorization: `Bearer ${tk}` } });
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(res.status, 200, `El paciente no puede descargar su documento (HTTP ${res.status}: ${body.toString().slice(0, 120)})`);
    assert.ok(body.subarray(0, 5).toString() === "%PDF-");
  });

  test("CP-E28 [RF-4.3] El médico adjunta un PDF al examen", async () => {
    const res = await upload(await login("medico"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: PDF_MIN, type: "application/pdf", name: "informe.pdf",
    });
    assert.equal(res.status, 201, res.text);
  });

  test("CP-E29 [RF-4.3] El médico adjunta una imagen PNG", async () => {
    const res = await upload(await login("medico"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: PNG_MIN, type: "image/png", name: "radiografia.png",
    });
    assert.equal(res.status, 201, res.text);
  });

  test("CP-E30 [RF-4.3] El médico adjunta un documento Word (DOC)", async () => {
    const res = await upload(await login("medico"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: Buffer.from("d0cf11e0a1b11ae1", "hex"), type: "application/msword", name: "indicaciones.doc",
    });
    assert.equal(res.status, 201, `DOC rechazado (HTTP ${res.status}): ${res.text.slice(0, 120)}`);
  });

  test("CP-E31 [RF-4.3] El médico adjunta una presentación (PPT)", async () => {
    const res = await upload(await login("medico"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: Buffer.from("d0cf11e0a1b11ae1", "hex"), type: "application/vnd.ms-powerpoint", name: "resultados.ppt",
    });
    assert.equal(res.status, 201, `PPT rechazado (HTTP ${res.status}): ${res.text.slice(0, 120)}`);
  });

  test("CP-E32 [NFR-SEG-5] Rechaza un HTML con script disfrazado de PDF (valida el contenido real)", async () => {
    const res = await upload(await login("medico"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: Buffer.from("<html><script>alert(document.cookie)</script></html>"), type: "application/pdf", name: "resultado.pdf",
    });
    assert.ok([400, 415, 422].includes(res.status), `Se aceptó un HTML con script como PDF (HTTP ${res.status})`);
  });

  test("CP-E33 [RF-4.4] Los documentos se guardan en storage interno con referencia en BD · BD", async (t) => {
    if (!dbDisponible) return t.skip("sin acceso a la BD");
    const tipo = sql("SELECT data_type FROM information_schema.columns WHERE table_name='documentos_examen' AND column_name='documento'");
    assert.notEqual(tipo, "bytea", "El archivo completo se guarda dentro de PostgreSQL (columna BYTEA), no en storage con referencia");
  });

  test("CP-E34 [RF-4 criterio] La subida y la descarga de un documento toman menos de 10 s", async () => {
    const tk = await login("medico");
    const t0 = performance.now();
    const res = await fetch(`${API_URL}/documentos/${ctx.docPaciente1}`, { headers: { Authorization: `Bearer ${tk}` } });
    await res.arrayBuffer();
    const descargaMs = performance.now() - t0;
    assert.ok(ctx.uploadMs < 10000, `Subida: ${Math.round(ctx.uploadMs)} ms`);
    assert.ok(descargaMs < 10000, `Descarga: ${Math.round(descargaMs)} ms`);
  });

  test("CP-E35 [RB-1] Un paciente no puede subir documentos", async () => {
    const res = await upload(await login("paciente"), { examen_medico_id: ctx.examenPaciente1, paciente_id: 1 }, {
      buffer: PDF_MIN, type: "application/pdf", name: "propio.pdf",
    });
    assert.equal(res.status, 403);
  });

  test("CP-E36 [NFR-SEG-4] Los archivos subidos no son accesibles sin autenticación (/files)", async () => {
    const res = await fetch(`${API_URL}/files/documentos/`);
    assert.ok([401, 403, 404].includes(res.status));
    const ruta = await fetch(`${API_URL}/files/documentos/../../package.json`);
    assert.ok(ruta.status !== 200, "Path traversal sobre /files");
  });
});

describe("RF-5 Auditoría y NFR-SEG-6 registro seguro", () => {
  async function auditoria() {
    const res = await request("GET", "/auditoria", { token: await login("admin") });
    return (Array.isArray(res.data) ? res.data : res.data.registros || []).map((r) => r.accion || "").join("\n");
  }

  test("CP-E37 [RF-5.1] Crear un paciente queda registrado en auditoría", async () => {
    const res = await crearPaciente(await login("medico"), { primer_nombre: `Audit${uniqueSuffix()}` });
    assert.equal(res.status, 201, res.text);
    assert.match(await auditoria(), /PACIENTES?_CREAR/i);
  });

  test("CP-E38 [RF-5.1] Descargar un documento queda registrado en auditoría", async () => {
    const antes = (await auditoria()).split("\n").length;
    const tk = await login("medico");
    await (await fetch(`${API_URL}/documentos/${ctx.docPaciente1}`, { headers: { Authorization: `Bearer ${tk}` } })).arrayBuffer();
    const log = await auditoria();
    assert.ok(log.split("\n").length > antes && /DESCARG|DOCUMENTOS_VER|DOCUMENTOS_DESCARGAR/i.test(log), "La descarga no generó registro de auditoría");
  });

  test("CP-E39 [RF-5.1] Eliminar un usuario queda registrado en auditoría sin error", async () => {
    const u = await crearUsuario(3);
    const res = await request("DELETE", `/usuarios/${u.id}`, { token: await login("admin") });
    assert.ok([200, 204].includes(res.status), `La eliminación falló al auditar (HTTP ${res.status}: ${res.text.slice(0, 160)})`);
    assert.match(await auditoria(), new RegExp(`USUARIOS?_ELIMINAR.*${u.id}|${u.nombre_usuario}`, "i"));
  });

  test("CP-E40 [NFR-SEG-6] Un paciente no puede escribir registros de auditoría arbitrarios", async () => {
    const res = await request("POST", "/auditoria", { token: await login("paciente"), body: { accion: "ADMIN borró la ficha 2 (falso)" } });
    assert.ok([403, 404, 405].includes(res.status), `Registro de auditoría falsificado aceptado (HTTP ${res.status})`);
  });
});

describe("RB Reglas de negocio y control de acceso por rol", () => {
  test("CP-E41 [RB-1] El paciente tiene solo lectura: no puede editar su ficha clínica", async () => {
    const res = await request("PUT", "/pacientes/1", { token: await login("paciente"), body: { alergias: "Ninguna (editado por paciente)" } });
    assert.equal(res.status, 403, `El paciente modificó su ficha clínica (HTTP ${res.status})`);
  });

  test("CP-E42 [RB-1] El paciente no puede crear exámenes", async () => {
    const res = await request("POST", "/examenes", { token: await login("paciente"), body: { tipo_examen_medico_id: 1, paciente_id: 1 } });
    assert.equal(res.status, 403);
  });

  test("CP-E43 [RB-1] El paciente no puede ver la ficha de otro paciente", async () => {
    const res = await request("GET", "/pacientes/2", { token: await login("paciente") });
    assert.equal(res.status, 403);
  });

  test("CP-E44 [RB-2] El administrador elimina un paciente (acceso completo)", async () => {
    const p = await crearPaciente(await login("medico"));
    const res = await request("DELETE", `/pacientes/${p.data.id ?? p.data.paciente?.id}`, { token: await login("admin") });
    assert.ok([200, 204].includes(res.status), `HTTP ${res.status}: ${res.text.slice(0, 140)}`);
  });

  test("CP-E45 [NFR-SEG-4] Un usuario autenticado sin rol admin no puede crear administradores", async () => {
    const s = uniqueSuffix();
    const res = await request("POST", "/usuarios", {
      token: await login("medico"),
      body: { nombre_usuario: `esc_${s}`, contrasena_hash: "Cuidarte+2026!", correo: `esc_${s}@test.cl`, rol_id: 1 },
    });
    assert.equal(res.status, 403, `El médico creó un administrador (HTTP ${res.status})`);
  });

  test("CP-E46 [NFR-SEG-4] El catálogo de roles no se puede modificar sin autenticación", async () => {
    const res = await request("POST", "/roles", { body: { nombre: `rol_${uniqueSuffix()}` } });
    assert.ok([401, 403].includes(res.status), `Rol creado sin token (HTTP ${res.status})`);
  });
});

describe("NFR-SEG Seguridad y cumplimiento", () => {
  test("CP-E47 [NFR-SEG-1] La API se publica con TLS (HTTPS y cabecera HSTS)", async () => {
    const res = await request("GET", "/");
    assert.ok(API_URL.startsWith("https://") || res.headers.get("strict-transport-security"), `La API responde en ${API_URL} sin TLS ni HSTS`);
  });

  test("CP-E48 [NFR-SEG-2] Las contraseñas se guardan con bcrypt · BD", async (t) => {
    if (!dbDisponible) return t.skip("sin acceso a la BD");
    const total = Number(sql("SELECT count(*) FROM usuarios"));
    const bcrypt = Number(sql("SELECT count(*) FROM usuarios WHERE contrasena ~ '^\\$2[aby]\\$'"));
    assert.equal(bcrypt, total, `${total - bcrypt} de ${total} contraseñas están en texto plano`);
  });

  test("CP-E49 [NFR-SEG-3] Los datos clínicos sensibles están cifrados en reposo · BD", async (t) => {
    if (!dbDisponible) return t.skip("sin acceso a la BD");
    const fila = sql("SELECT rut || '|' || coalesce(enfermedades_cronicas,'') FROM pacientes WHERE id=1");
    assert.doesNotMatch(fila, /11111111-1|Hipertensi/, `RUT y diagnóstico legibles en la BD: ${fila}`);
  });

  test("CP-E50 [NFR-SEG-5] Inyección SQL en la búsqueda por RUT no altera la consulta", async () => {
    const res = await request("GET", `/pacientes/buscar/rut/${encodeURIComponent("1' OR '1'='1")}`, { token: await login("medico") });
    assert.ok([400, 404].includes(res.status), `HTTP ${res.status}`);
  });

  test("CP-E51 [NFR-SEG-5] Inyección SQL en el login no permite el acceso", async () => {
    const res = await request("POST", "/autenticacion/login", { body: { nombre_usuario: "admin' --", password: "x' OR '1'='1" } });
    assert.equal(res.status, 401);
  });

  test("CP-E52 [NFR-SEG-5] Rechaza o sanea HTML/JavaScript en los datos del paciente (XSS almacenado)", async () => {
    const res = await crearPaciente(await login("medico"), { primer_nombre: "<img src=x onerror=alert(1)>" });
    const guardado = JSON.stringify(res.data);
    assert.ok(res.status === 400 || !/<img src=x onerror/.test(guardado), "La API guardó y devolvió el payload XSS sin sanear");
  });

  test("CP-E53 [NFR-SEG-5] CORS restringido al frontend (mitiga CSRF desde otros sitios)", async () => {
    const res = await request("GET", "/", { headers: { Origin: "https://sitio-malicioso.example" } });
    assert.notEqual(res.headers.get("access-control-allow-origin"), "*", "CORS acepta cualquier origen");
  });

  test("CP-E54 [NFR-SEG-9] Un JWT forjado con el secreto publicado en el repositorio es rechazado", async () => {
    const forjado = signJwt({ usuarioId: 1, nombreUsuario: "admin", rolNombre: "admin", exp: Math.floor(Date.now() / 1000) + 600 }, LEAKED_JWT_SECRET);
    const res = await request("GET", "/usuarios", { token: forjado });
    assert.equal(res.status, 401, `Token forjado aceptado (HTTP ${res.status})`);
  });

  test("CP-E55 [NFR-SEG-6] Los errores no exponen detalles internos de la base de datos", async () => {
    const res = await request("GET", "/pacientes/abc", { token: await login("medico") });
    assert.doesNotMatch(res.text, /invalid input syntax|bigint|syntax error/i, res.text.slice(0, 140));
  });

  test("CP-E56 [NFR-SEG-8] El login limita intentos fallidos (protección de cuentas)", async () => {
    let bloqueado = false;
    for (let i = 0; i < 12; i++) {
      const r = await request("POST", "/autenticacion/login", { body: { nombre_usuario: "medico", password: `mala${i}` } });
      if ([423, 429].includes(r.status)) {
        bloqueado = true;
        break;
      }
    }
    assert.ok(bloqueado, "12 intentos fallidos sin bloqueo (HTTP 429)");
  });
});
