// What the person may bring: their organization and departments (or, on an older Biz, a
// project), and every way Biz can say no.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDepartments, parseProjects, readAccess } from "../../src/biz/reading.ts";
import { parseBizUrl } from "../../src/biz/origin.ts";
import { signIn } from "../../src/biz/oauth.ts";
import { ADMIN_INFO, fakeBiz } from "./fake-biz.ts";

const ID = "4c1289f4-6c82-4207-989e-e2d08b598c69";
const LIDER = { id: "lider", name: "Líder", custom: false, levels: { objetivos: 2, agentes: 2, fuentes: 2 } };
const MIEMBRO = { id: "miembro", name: "Miembro", custom: false, levels: { objetivos: 1, agentes: 1, fuentes: 1 } };
// What an admin and a department member got from a local Fyso Business, ids shortened.
const ADMIN = {
  organizacion: "local-org",
  departamentos: [
    { departamento_id: "d2", nombre: "Operaciones", rol: LIDER, equipos: [{ equipo_id: "e2", nombre: "Equipo Transversal" }] },
    { departamento_id: "d1", nombre: "Ventas", rol: LIDER, equipos: [] },
  ],
};
const MEMBER = { organizacion: "local-org", departamentos: [{ departamento_id: "d1", nombre: "Ventas", rol: MIEMBRO, equipos: [] }] };
const MEMBER_ABOUT = { info: "Texto de prueba sin la frase de admin.", organizacion: "Local Org" };
const REFUSAL = "acceso_denegado: la credencial no tiene departamentos vigentes.";

test("departments: an admin is told apart only by contexto's words, with the organization's display name", () => {
  assert.deepEqual(parseDepartments(ADMIN, { info: ADMIN_INFO, organizacion: "Local Org" }), {
    kind: "organization",
    organization: "local-org",
    organizationName: "Local Org",
    admin: true,
    departments: [
      { id: "d2", name: "Operaciones", role: "Líder" },
      { id: "d1", name: "Ventas", role: "Líder" },
    ],
  });
  // Without contexto (failed, or Biz changed its words): the departments and roles still show.
  assert.deepEqual(parseDepartments(ADMIN), {
    kind: "organization",
    organization: "local-org",
    organizationName: null,
    admin: false,
    departments: [
      { id: "d2", name: "Operaciones", role: "Líder" },
      { id: "d1", name: "Ventas", role: "Líder" },
    ],
  });
});

test("departments: a member sees theirs with the role in each", () => {
  assert.deepEqual(parseDepartments(MEMBER, MEMBER_ABOUT), {
    kind: "organization",
    organization: "local-org",
    organizationName: "Local Org",
    admin: false,
    departments: [{ id: "d1", name: "Ventas", role: "Miembro" }],
  });
});

test("departments: none is no access unless an admin; a malformed answer is an error", () => {
  assert.deepEqual(parseDepartments({ organizacion: "acme", departamentos: [] }, MEMBER_ABOUT), { kind: "no-access", organization: "acme", message: null });
  assert.deepEqual(parseDepartments({ organizacion: "acme", departamentos: [{ nombre: "no id" }] }), { kind: "no-access", organization: "acme", message: null });
  assert.equal(parseDepartments({ organizacion: "acme", departamentos: [] }, { info: ADMIN_INFO }).kind, "organization");
  for (const bad of [null, {}, { departamentos: [] }, { organizacion: "Not A Slug", departamentos: [] }, { organizacion: "acme", departamentos: {} }]) {
    assert.deepEqual(parseDepartments(bad), { kind: "error", reason: "unexpected_response", message: null });
  }
});

test("legacy projects: level and teams, ids lowercased, invalid ids dropped; none is its own outcome", () => {
  assert.deepEqual(
    parseProjects({
      organizacion: "acme-org",
      proyectos: [
        { proyecto_id: ID.toUpperCase(), nombre: "Demo project", nivel: { id: "x", nombre: "Operador" }, equipos: [{ equipo_id: "t", nombre: "Soporte Desktop" }] },
        { proyecto_id: "not-a-uuid", nombre: "Broken" },
        { proyecto_id: "11111111-2222-3333-4444-555555555555", nombre: "Sin\nnivel" },
      ],
    }),
    {
      kind: "projects",
      organization: "acme-org",
      projects: [
        { id: ID, name: "Demo project", level: "Operador", teams: ["Soporte Desktop"] },
        { id: "11111111-2222-3333-4444-555555555555", name: "Sin nivel", level: "", teams: [] },
      ],
    },
  );
  assert.deepEqual(parseProjects({ organizacion: "acme", proyectos: [] }), { kind: "empty", organization: "acme" });
  assert.deepEqual(parseProjects({ organizacion: "acme", proyectos: {} }), { kind: "error", reason: "unexpected_response", message: null });
});

test("read: departments over MCP; legacy projects only when Biz does not offer the departments tool", async () => {
  const biz = await fakeBiz();
  try {
    const { grant } = await signIn({ origin: biz.origin, clientName: "x", timeoutMs: 5000, page: () => "", open: async (u) => void biz.browser(u) });
    biz.tools = { departamentos_framework: { value: MEMBER }, contexto: { value: MEMBER_ABOUT }, proyectos_framework: { value: { organizacion: "acme", proyectos: [] } } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), parseDepartments(MEMBER, MEMBER_ABOUT));
    // contexto failing costs only the display name and the admin line.
    biz.tools.contexto = { result: { isError: true, content: [{ type: "text", text: "boom" }] } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { ...parseDepartments(MEMBER, MEMBER_ABOUT), organizationName: null });
    biz.tools = { proyectos_framework: { value: { organizacion: "acme", proyectos: [{ proyecto_id: ID, nombre: "P", nivel: { nombre: "L" }, equipos: [] }] } } };
    assert.equal((await readAccess(biz.origin, grant.accessToken)).kind, "projects");
    biz.tools = { proyectos_framework: { result: { structuredContent: { organizacion: "acme", proyectos: [] } } } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "empty", organization: "acme" });
    biz.tools = { otra: { value: {} } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "error", reason: "unexpected_response", message: null });
    assert.deepEqual(await readAccess(biz.origin, "at-revoked"), { kind: "error", reason: "refused", message: null });
  } finally {
    await biz.close();
  }
  assert.deepEqual(await readAccess(parseBizUrl("http://127.0.0.1:9")!, "t"), { kind: "error", reason: "unreachable", message: null });
});

test("read: Biz's refusal reaches the window in its own words, never as 'try again later'", async () => {
  const biz = await fakeBiz();
  try {
    const { grant } = await signIn({ origin: biz.origin, clientName: "x", timeoutMs: 5000, page: () => "", open: async (u) => void biz.browser(u) });
    // A grant Biz refuses on every call, `initialize` included.
    biz.refuse = REFUSAL;
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "no-access", organization: null, message: REFUSAL });
    biz.refuse = "error_de_prueba: algo falló.\nSegunda línea.";
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "error", reason: "tool_error", message: "error_de_prueba: algo falló. Segunda línea." });
    biz.refuse = null;
    biz.tools = { departamentos_framework: { result: { isError: true, content: [{ type: "text", text: REFUSAL }] } } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "no-access", organization: null, message: REFUSAL });
    biz.tools = { departamentos_framework: { result: { isError: true, content: [{ type: "text", text: "x".repeat(400) }] } } };
    const long = await readAccess(biz.origin, grant.accessToken);
    assert.equal(long.kind === "error" && long.message?.length, 300, "bounded");
    biz.tools = { departamentos_framework: { result: { isError: true, content: [] } } };
    assert.deepEqual(await readAccess(biz.origin, grant.accessToken), { kind: "error", reason: "tool_error", message: null });
  } finally {
    await biz.close();
  }
});
