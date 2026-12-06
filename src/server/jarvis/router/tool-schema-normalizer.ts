/**
 * @file tool-schema-normalizer.ts
 * @description Provider-specific JSON Schema normalizers for Gemini, Groq, Mistral,
 *              and OpenRouter tool declarations plus schema error attribution.
 *              Eliminates Gemini Protobuf `FunctionDeclaration` 400s (`type: ["string","null"]`,
 *              `anyOf` nullable unions, `$schema`, `additionalProperties`) and Groq 400
 *              `tool_use_failed` numeric bound rejections (`maxResults`, `limit`).
 *
 * @responsibilities
 * - Convert LangChain `StructuredToolInterface` / Zod v4 / OpenAI tool inputs to raw JSON Schema.
 * - Implement `toGeminiSchema`, `toGroqSchema`, `toMistralSchema`, and `toOpenRouterSchema`.
 * - Convert tool arrays via `normalizeToolsForProvider(tools, provider)` before `.bindTools()`.
 * - Parse Gemini `function_declarations[N]` and Groq `parameters for tool <name>` 400 errors.
 * - Compute deterministic `toolSetHash` for deployment-scoped schema breakers.
 *
 * @dependencies
 * - node:crypto: createHash
 * - @langchain/core/language_models/base: isOpenAITool
 * - @langchain/core/language_models/chat_models: BindToolsInput
 * - @langchain/core/utils/function_calling: isLangChainTool
 * - @langchain/core/utils/json_schema: toJsonSchema
 * - @langchain/core/utils/types: isInteropZodSchema
 * - @langchain/core/utils/standard_schema: isSerializableSchema
 * - src/server/jarvis/types.ts: LlmProviderName
 *
 * @usedBy
 * - src/server/jarvis/router/model-factory.ts
 * - tests/jarvis-v10-schema-contract.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { createHash } from "node:crypto";
import { isOpenAITool } from "@langchain/core/language_models/base";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";
import { isLangChainTool } from "@langchain/core/utils/function_calling";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { isSerializableSchema } from "@langchain/core/utils/standard_schema";
import { isInteropZodSchema } from "@langchain/core/utils/types";
import type { LlmProviderName } from "../types";

export interface NormalizedOpenAITool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface NormalizedGeminiToolBundle {
  functionDeclarations: GeminiFunctionDeclaration[];
}

export type ProviderNormalizedToolPayload =
  NormalizedOpenAITool[] | NormalizedGeminiToolBundle[];

const GEMINI_FORBIDDEN_KEYS = new Set([
  "$schema",
  "$id",
  "$defs",
  "definitions",
  "$ref",
  "additionalProperties",
  "default",
  "examples",
  "propertyNames",
  "patternProperties",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "strict",
]);

const OPENAI_COMPAT_STRIP_KEYS = new Set([
  "$schema",
  "$id",
  "$defs",
  "definitions",
  "$ref",
  "additionalProperties",
  "strict",
  "examples",
  "propertyNames",
  "patternProperties",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function collectDefs(root: Record<string, unknown>): Record<string, unknown> {
  const defs: Record<string, unknown> = {};
  if (isPlainObject(root.$defs)) {
    Object.assign(defs, root.$defs);
  }
  if (isPlainObject(root.definitions)) {
    Object.assign(defs, root.definitions);
  }
  return defs;
}

function resolveRefTarget(
  ref: string,
  defs: Record<string, unknown>,
): Record<string, unknown> | null {
  const match = ref.match(/^#\/(?:\$defs|definitions)\/(.+)$/);
  if (!match) return null;
  const key = decodeURIComponent(match[1]!);
  const target = defs[key];
  return isPlainObject(target) ? target : null;
}

function dereferenceSchema(
  node: unknown,
  defs: Record<string, unknown>,
  seenRefs: Set<string>,
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => dereferenceSchema(item, defs, seenRefs));
  }
  if (!isPlainObject(node)) {
    return node;
  }

  let working: Record<string, unknown> = { ...node };
  if (typeof working.$ref === "string") {
    const ref = working.$ref;
    if (!seenRefs.has(ref)) {
      const target = resolveRefTarget(ref, defs);
      if (target) {
        const nextSeen = new Set(seenRefs);
        nextSeen.add(ref);
        const rest = { ...working };
        delete rest.$ref;
        const resolved = dereferenceSchema(target, defs, nextSeen);
        if (isPlainObject(resolved)) {
          working = { ...resolved, ...rest };
        }
      }
    } else {
      const rest = { ...working };
      delete rest.$ref;
      working = { type: "object", ...rest };
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(working)) {
    if (k === "$defs" || k === "definitions") continue;
    out[k] = dereferenceSchema(v, defs, seenRefs);
  }
  return out;
}

function appendDescriptionNote(
  existing: unknown,
  note: string,
): string | undefined {
  const cleanNote = note.trim();
  const base = typeof existing === "string" ? existing.trim() : "";
  if (!cleanNote) return base || undefined;
  if (!base) return cleanNote;
  if (base.includes(cleanNote)) return base;
  return `${base} (${cleanNote})`;
}

function collapseUnionForGemini(
  branches: unknown[],
  parent: Record<string, unknown>,
): Record<string, unknown> {
  const nonNull: Record<string, unknown>[] = [];
  let hasNull = false;
  for (const b of branches) {
    if (!isPlainObject(b)) continue;
    if (b.type === "null") {
      hasNull = true;
      continue;
    }
    nonNull.push(b);
  }

  if (nonNull.length === 1) {
    const merged: Record<string, unknown> = {
      ...nonNull[0]!,
      ...(parent.description && !nonNull[0]!.description
        ? { description: parent.description }
        : {}),
      ...(hasNull ? { nullable: true } : {}),
    };
    return merged;
  }

  const branchTypes = nonNull
    .map((b) => (typeof b.type === "string" ? b.type : "value"))
    .join(" | ");
  const desc = appendDescriptionNote(
    parent.description,
    branchTypes ? `Accepted types: ${branchTypes}` : "",
  );
  return {
    type: "string",
    ...(desc ? { description: desc } : {}),
    ...(hasNull ? { nullable: true } : {}),
  };
}

function collapseAllOf(
  branches: unknown[],
  parent: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  const mergedProps: Record<string, unknown> = {};
  const mergedReq: string[] = [];

  for (const branch of branches) {
    if (!isPlainObject(branch)) continue;
    if (isPlainObject(branch.properties)) {
      Object.assign(mergedProps, branch.properties);
    }
    if (Array.isArray(branch.required)) {
      for (const req of branch.required) {
        if (typeof req === "string" && !mergedReq.includes(req)) {
          mergedReq.push(req);
        }
      }
    }
    for (const [k, v] of Object.entries(branch)) {
      if (k !== "properties" && k !== "required") {
        merged[k] = v;
      }
    }
  }

  const out: Record<string, unknown> = {
    ...merged,
    ...parent,
  };
  delete out.allOf;
  if (Object.keys(mergedProps).length > 0) {
    out.properties = {
      ...mergedProps,
      ...(isPlainObject(parent.properties) ? parent.properties : {}),
    };
  }
  if (mergedReq.length > 0) {
    const parentReq = Array.isArray(parent.required)
      ? parent.required.filter((r): r is string => typeof r === "string")
      : [];
    out.required = Array.from(new Set([...mergedReq, ...parentReq]));
  }
  return out;
}

function normalizeGeminiNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => normalizeGeminiNode(item));
  }
  if (!isPlainObject(node)) {
    return node;
  }

  let working: Record<string, unknown> = { ...node };

  if (Array.isArray(working.allOf)) {
    working = collapseAllOf(working.allOf, working);
  }

  if (Array.isArray(working.anyOf)) {
    const collapsed = collapseUnionForGemini(working.anyOf, working);
    const rest = { ...working };
    delete rest.anyOf;
    working = { ...rest, ...collapsed };
  } else if (Array.isArray(working.oneOf)) {
    const collapsed = collapseUnionForGemini(working.oneOf, working);
    const rest = { ...working };
    delete rest.oneOf;
    working = { ...rest, ...collapsed };
  }

  if ("const" in working) {
    const constVal = working.const;
    if (typeof constVal === "string") {
      working.type = "string";
      working.enum = [constVal];
    } else if (typeof constVal === "number") {
      working.type = Number.isInteger(constVal) ? "integer" : "number";
      working.description = appendDescriptionNote(
        working.description,
        `Exact value: ${constVal}`,
      );
    } else if (typeof constVal === "boolean") {
      working.type = "boolean";
      working.description = appendDescriptionNote(
        working.description,
        `Exact value: ${String(constVal)}`,
      );
    }
    delete working.const;
  }

  if (Array.isArray(working.type)) {
    const rawTypes = working.type.filter(
      (t): t is string => typeof t === "string",
    );
    const hasNull = rawTypes.includes("null");
    const nonNullTypes = rawTypes.filter((t) => t !== "null");
    if (nonNullTypes.length === 1) {
      working.type = nonNullTypes[0];
    } else if (nonNullTypes.length > 1) {
      working.type = "string";
      working.description = appendDescriptionNote(
        working.description,
        `Accepted types: ${nonNullTypes.join(" | ")}`,
      );
    } else {
      working.type = "string";
    }
    if (hasNull) {
      working.nullable = true;
    }
  } else if (working.type === "null") {
    working.type = "string";
    working.nullable = true;
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(working)) {
    if (GEMINI_FORBIDDEN_KEYS.has(key)) continue;
    if (key === "properties" && isPlainObject(val)) {
      const normalizedProps: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(val)) {
        normalizedProps[propName] = normalizeGeminiNode(propSchema);
      }
      out.properties = normalizedProps;
      continue;
    }
    if (key === "items") {
      out.items = normalizeGeminiNode(val);
      continue;
    }
    out[key] = normalizeGeminiNode(val);
  }

  // Gemini Protobuf Schema only allows string enums and non-empty enum arrays.
  if (Array.isArray(out.enum)) {
    const stringEnums = out.enum
      .map((item) => (typeof item === "string" ? item : String(item)))
      .filter((s) => s.length > 0);
    if (stringEnums.length > 0 && out.type === "string") {
      out.enum = stringEnums;
    } else {
      delete out.enum;
    }
  }

  if (out.type === "object" || isPlainObject(out.properties)) {
    out.type = "object";
    const props = isPlainObject(out.properties) ? out.properties : {};
    out.properties = props;
    if (Array.isArray(out.required)) {
      const propKeys = new Set(Object.keys(props));
      const validRequired = out.required.filter(
        (r): r is string => typeof r === "string" && propKeys.has(r),
      );
      if (validRequired.length > 0) {
        out.required = validRequired;
      } else {
        delete out.required;
      }
    }
  }

  if (out.type === "array" && !isPlainObject(out.items)) {
    out.items = { type: "string" };
  }

  return out;
}

/**
 * Normalizes a JSON Schema object for Gemini's Protobuf `FunctionDeclaration` / `responseSchema`.
 */
export function toGeminiSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const defs = collectDefs(schema);
  const dereferenced = dereferenceSchema(schema, defs, new Set());
  const normalized = normalizeGeminiNode(dereferenced);
  return isPlainObject(normalized)
    ? normalized
    : { type: "object", properties: {} };
}

function normalizeOpenAiCompatNode(
  node: unknown,
  options: {
    mode: "groq" | "mistral" | "openrouter";
    propName?: string;
    isRequired?: boolean;
  },
): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => normalizeOpenAiCompatNode(item, options));
  }
  if (!isPlainObject(node)) {
    return node;
  }

  let working: Record<string, unknown> = { ...node };

  if (Array.isArray(working.allOf)) {
    working = collapseAllOf(working.allOf, working);
  }

  if (Array.isArray(working.anyOf) || Array.isArray(working.oneOf)) {
    const branches = Array.isArray(working.anyOf)
      ? working.anyOf
      : (working.oneOf as unknown[]);
    const nonNull = branches.filter(
      (b): b is Record<string, unknown> =>
        isPlainObject(b) && b.type !== "null",
    );
    const hasNull = branches.some((b) => isPlainObject(b) && b.type === "null");
    if (nonNull.length === 1) {
      const chosen = nonNull[0]!;
      working = {
        ...working,
        ...chosen,
        ...(hasNull
          ? {
              description: appendDescriptionNote(
                working.description ?? chosen.description,
                "nullable",
              ),
            }
          : {}),
      };
      delete working.anyOf;
      delete working.oneOf;
    } else {
      // Groq, Mistral, and OpenRouter validators frequently reject nested multi-branch anyOf/oneOf.
      const primary = nonNull[0] ?? { type: "string" };
      working = {
        ...working,
        ...primary,
        description: appendDescriptionNote(
          working.description,
          nonNull.length > 1
            ? `Accepted: ${nonNull.map((b) => String(b.type ?? "value")).join(" | ")}`
            : "",
        ),
      };
      delete working.anyOf;
      delete working.oneOf;
    }
  }

  if (Array.isArray(working.type)) {
    const rawTypes = working.type.filter(
      (t): t is string => typeof t === "string",
    );
    const hasNull = rawTypes.includes("null");
    const nonNull = rawTypes.filter((t) => t !== "null");
    working.type = nonNull[0] ?? "string";
    if (hasNull) {
      working.description = appendDescriptionNote(
        working.description,
        "nullable",
      );
    }
  }

  if (options.mode === "mistral" && "default" in working) {
    delete working.default;
  }

  // Groq validates JSON Schema constraints server-side (`tool_use_failed` / `response_format`),
  // rejecting harmless overflows or `.default()` omissions. Relax numeric, string, array,
  // pattern/format, and default constraints into description hints while local Zod enforces bounds.
  if (options.mode === "groq") {
    if ("default" in working) {
      if (working.default !== undefined && working.default !== null) {
        working.description = appendDescriptionNote(
          working.description,
          `Default: ${String(working.default)}`,
        );
      }
      delete working.default;
    }

    if (working.type === "integer" || working.type === "number") {
      const min =
        typeof working.minimum === "number" ? working.minimum : undefined;
      const max =
        typeof working.maximum === "number" ? working.maximum : undefined;
      const exMin =
        typeof working.exclusiveMinimum === "number"
          ? working.exclusiveMinimum
          : undefined;
      const exMax =
        typeof working.exclusiveMaximum === "number"
          ? working.exclusiveMaximum
          : undefined;

      const notes: string[] = [];
      if (min !== undefined && max !== undefined) {
        notes.push(`Clamped to ${min}..${max}`);
      } else {
        if (min !== undefined) notes.push(`Minimum ${min}`);
        if (max !== undefined) notes.push(`Clamped max ${max}`);
      }
      if (exMin !== undefined) notes.push(`Must be > ${exMin}`);
      if (exMax !== undefined) notes.push(`Must be < ${exMax}`);

      if (notes.length > 0) {
        working.description = appendDescriptionNote(
          working.description,
          notes.join("; "),
        );
        delete working.minimum;
        delete working.maximum;
        delete working.exclusiveMinimum;
        delete working.exclusiveMaximum;
      }
    }

    if (working.type === "string") {
      const notes: string[] = [];
      if (typeof working.minLength === "number") {
        notes.push(`Min length ${working.minLength}`);
        delete working.minLength;
      }
      if (typeof working.maxLength === "number") {
        notes.push(`Max length ${working.maxLength}`);
        delete working.maxLength;
      }
      if (typeof working.format === "string") {
        notes.push(`Format: ${working.format}`);
        delete working.format;
      }
      if (typeof working.pattern === "string") {
        notes.push(`Pattern: ${working.pattern}`);
        delete working.pattern;
      }
      if (notes.length > 0) {
        working.description = appendDescriptionNote(
          working.description,
          notes.join("; "),
        );
      }
    }

    if (working.type === "array") {
      const minItems =
        typeof working.minItems === "number" ? working.minItems : undefined;
      const maxItems =
        typeof working.maxItems === "number" ? working.maxItems : undefined;
      const note =
        minItems !== undefined && maxItems !== undefined
          ? `${minItems}..${maxItems} items`
          : minItems !== undefined
            ? `At least ${minItems} items`
            : maxItems !== undefined
              ? `At most ${maxItems} items`
              : "";
      if (note) {
        working.description = appendDescriptionNote(working.description, note);
      }
      delete working.minItems;
      delete working.maxItems;
    }
  }

  const out: Record<string, unknown> = {};
  const defaultedPropNames = new Set<string>();
  if (isPlainObject(working.properties)) {
    for (const [propName, propVal] of Object.entries(working.properties)) {
      if (isPlainObject(propVal) && "default" in propVal) {
        defaultedPropNames.add(propName);
      }
    }
  }
  const requiredSet = new Set(
    Array.isArray(working.required)
      ? working.required.filter((r): r is string => typeof r === "string")
      : [],
  );

  for (const [key, val] of Object.entries(working)) {
    if (OPENAI_COMPAT_STRIP_KEYS.has(key)) continue;
    if (key === "properties" && isPlainObject(val)) {
      const nextProps: Record<string, unknown> = {};
      for (const [propName, propVal] of Object.entries(val)) {
        nextProps[propName] = normalizeOpenAiCompatNode(propVal, {
          mode: options.mode,
          propName,
          isRequired: requiredSet.has(propName),
        });
      }
      out.properties = nextProps;
      continue;
    }
    if (key === "items") {
      out.items = normalizeOpenAiCompatNode(val, { mode: options.mode });
      continue;
    }
    out[key] = normalizeOpenAiCompatNode(val, { mode: options.mode });
  }

  if (out.type === "object" || isPlainObject(out.properties)) {
    out.type = "object";
    out.properties = isPlainObject(out.properties) ? out.properties : {};
    if (Array.isArray(out.required)) {
      const propKeys = new Set(Object.keys(out.properties as object));
      const validReq = out.required.filter(
        (r): r is string =>
          typeof r === "string" &&
          propKeys.has(r) &&
          !defaultedPropNames.has(r),
      );
      if (validReq.length > 0) {
        out.required = validReq;
      } else {
        delete out.required;
      }
    }
  }

  return out;
}

/**
 * Normalizes a JSON Schema object for Groq OpenAI-compatible function calling
 * (strips nullable arrays and relaxes optional/pagination numeric bounds).
 */
export function toGroqSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const defs = collectDefs(schema);
  const dereferenced = dereferenceSchema(schema, defs, new Set());
  const normalized = normalizeOpenAiCompatNode(dereferenced, { mode: "groq" });
  return isPlainObject(normalized)
    ? normalized
    : { type: "object", properties: {} };
}

/**
 * Normalizes a JSON Schema object for Mistral Small 4 function calling.
 */
export function toMistralSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const defs = collectDefs(schema);
  const dereferenced = dereferenceSchema(schema, defs, new Set());
  const normalized = normalizeOpenAiCompatNode(dereferenced, {
    mode: "mistral",
  });
  return isPlainObject(normalized)
    ? normalized
    : { type: "object", properties: {} };
}

/**
 * Normalizes a JSON Schema object for OpenRouter OpenAI-compatible models.
 */
export function toOpenRouterSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const defs = collectDefs(schema);
  const dereferenced = dereferenceSchema(schema, defs, new Set());
  const normalized = normalizeOpenAiCompatNode(dereferenced, {
    mode: "openrouter",
  });
  return isPlainObject(normalized)
    ? normalized
    : { type: "object", properties: {} };
}

function schemaToRawJsonSchema(schema: unknown): Record<string, unknown> {
  if (!schema) return { type: "object", properties: {} };
  if (isInteropZodSchema(schema) || isSerializableSchema(schema)) {
    const converted = toJsonSchema(schema as never);
    return isPlainObject(converted)
      ? converted
      : { type: "object", properties: {} };
  }
  if (isPlainObject(schema)) {
    return schema;
  }
  return { type: "object", properties: {} };
}

export function extractToolMetadata(toolInput: BindToolsInput): {
  name: string;
  description: string;
  rawSchema: Record<string, unknown>;
} | null {
  if (isLangChainTool(toolInput)) {
    return {
      name: toolInput.name,
      description: toolInput.description || `Call ${toolInput.name}.`,
      rawSchema: schemaToRawJsonSchema(toolInput.schema),
    };
  }
  if (isOpenAITool(toolInput)) {
    return {
      name: toolInput.function.name,
      description:
        toolInput.function.description || `Call ${toolInput.function.name}.`,
      rawSchema: schemaToRawJsonSchema(toolInput.function.parameters),
    };
  }
  if (isPlainObject(toolInput) && typeof toolInput.name === "string") {
    return {
      name: toolInput.name,
      description:
        typeof toolInput.description === "string"
          ? toolInput.description
          : `Call ${toolInput.name}.`,
      rawSchema: schemaToRawJsonSchema(toolInput.parameters),
    };
  }
  return null;
}

/**
 * Extracts raw tool names in declaration order for index-based Gemini error attribution.
 */
export function extractToolNames(tools?: BindToolsInput[]): string[] {
  if (!tools || tools.length === 0) return [];
  const names: string[] = [];
  for (const t of tools) {
    const meta = extractToolMetadata(t);
    if (meta?.name) names.push(meta.name);
  }
  return names;
}

/**
 * Converts LangChain/OpenAI tool inputs into provider-safe declarations before `.bindTools()`.
 */
export function normalizeToolsForProvider(
  tools: BindToolsInput[],
  provider: LlmProviderName,
): ProviderNormalizedToolPayload {
  if (provider === "gemini") {
    const declarations: GeminiFunctionDeclaration[] = [];
    for (const toolInput of tools) {
      const meta = extractToolMetadata(toolInput);
      if (!meta) continue;
      const geminiParams = toGeminiSchema(meta.rawSchema);
      const props = isPlainObject(geminiParams.properties)
        ? geminiParams.properties
        : {};
      if (Object.keys(props).length === 0) {
        declarations.push({
          name: meta.name,
          description: meta.description,
        });
      } else {
        declarations.push({
          name: meta.name,
          description: meta.description,
          parameters: geminiParams,
        });
      }
    }
    return declarations.length > 0
      ? [{ functionDeclarations: declarations }]
      : [];
  }

  const normalizer =
    provider === "groq"
      ? toGroqSchema
      : provider === "mistral"
        ? toMistralSchema
        : toOpenRouterSchema;

  const normalizedTools: NormalizedOpenAITool[] = [];
  for (const toolInput of tools) {
    const meta = extractToolMetadata(toolInput);
    if (!meta) continue;
    normalizedTools.push({
      type: "function",
      function: {
        name: meta.name,
        description: meta.description,
        parameters: normalizer(meta.rawSchema),
      },
    });
  }
  return normalizedTools;
}

/**
 * Converts tool declarations to OpenAI-compatible `{ type: "function", function: ... }`
 * payloads normalized for the target OpenAI-compatible provider endpoint (Groq, Mistral,
 * OpenRouter, or Gemini's OpenAI compatibility gateway).
 */
export function normalizeOpenAiCompatToolsForProvider(
  tools: BindToolsInput[],
  provider: LlmProviderName,
): NormalizedOpenAITool[] {
  const normalizer =
    provider === "gemini"
      ? toGeminiSchema
      : provider === "groq"
        ? toGroqSchema
        : provider === "mistral"
          ? toMistralSchema
          : toOpenRouterSchema;

  const normalizedTools: NormalizedOpenAITool[] = [];
  for (const toolInput of tools) {
    const meta = extractToolMetadata(toolInput);
    if (!meta) continue;
    normalizedTools.push({
      type: "function",
      function: {
        name: meta.name,
        description: meta.description,
        parameters: normalizer(meta.rawSchema),
      },
    });
  }
  return normalizedTools;
}

/**
 * Converts a Zod/JSON schema to a Gemini-compatible `responseSchema` object.
 */
export function normalizeStructuredSchemaForProvider(
  schema: unknown,
  provider: LlmProviderName,
): Record<string, unknown> {
  const raw = schemaToRawJsonSchema(schema);
  if (provider === "gemini") return toGeminiSchema(raw);
  if (provider === "groq") return toGroqSchema(raw);
  if (provider === "mistral") return toMistralSchema(raw);
  return toOpenRouterSchema(raw);
}

/**
 * Computes a short deterministic hash of bound tool names for deployment-scoped schema breakers.
 */
export function computeToolSetHash(toolNames: readonly string[]): string {
  if (toolNames.length === 0) return "none";
  const sorted = [...toolNames].sort().join(",");
  return createHash("sha256").update(sorted).digest("hex").slice(0, 12);
}

/**
 * Parses Gemini and Groq HTTP 400 schema validation errors and attributes the exact offending tool name.
 */
export function parseSchemaErrorAttribution(
  err: unknown,
  boundToolNames: readonly string[] = [],
): { isSchemaError: boolean; toolName: string | null } {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String(err ?? "");

  const geminiIndexMatch = rawMsg.match(/function_declarations\[(\d+)\]/i);
  if (geminiIndexMatch) {
    const idx = Number.parseInt(geminiIndexMatch[1]!, 10);
    const toolName =
      Number.isInteger(idx) && idx >= 0 && idx < boundToolNames.length
        ? (boundToolNames[idx] ?? null)
        : null;
    return { isSchemaError: true, toolName };
  }

  const groqToolMatch = rawMsg.match(
    /parameters\s+for\s+tool\s+['"`]?([a-zA-Z0-9_-]+)['"`]?/i,
  );
  if (groqToolMatch) {
    return { isSchemaError: true, toolName: groqToolMatch[1] ?? null };
  }

  const groqFailedGenMatch = rawMsg.match(/"name"\s*:\s*"([a-zA-Z0-9_-]+)"/i);
  const looksLikeSchemaError =
    /proto\s+field\s+is\s+not\s+repeating|cannot\s+start\s+list|tool_use_failed|tool\s+call\s+validation\s+failed|invalid_argument.*schema|invalid\s+schema|schema.*invalid/i.test(
      rawMsg,
    );

  if (looksLikeSchemaError) {
    const candidateName = groqFailedGenMatch?.[1] ?? null;
    const verifiedName =
      candidateName &&
      (boundToolNames.length === 0 || boundToolNames.includes(candidateName))
        ? candidateName
        : null;
    return { isSchemaError: true, toolName: verifiedName };
  }

  return { isSchemaError: false, toolName: null };
}

/**
 * Distinguishes runtime LLM tool-argument validation failures (e.g. Groq rejecting a single
 * generated argument value) from static tool-definition schema rejections.
 */
export function isRuntimeToolCallMismatch(err: unknown): boolean {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String(err ?? "");

  if (
    /proto\s+field\s+is\s+not\s+repeating|cannot\s+start\s+list|function_declarations\[\d+\]|invalid\s+json\s+schema\s+for\s+response_format|invalid_argument.*schema/i.test(
      rawMsg,
    )
  ) {
    return false;
  }

  return /tool\s+call\s+validation\s+failed|parameters\s+for\s+tool\s+['"`]?[a-zA-Z0-9_-]+['"`]?\s+did\s+not\s+match\s+schema|tool_use_failed/i.test(
    rawMsg,
  );
}

/**
 * Detects HTTP 400 rejections specifically targeting OpenAI-compatible `response_format`
 * (`json_schema`), enabling immediate `json_object` (`jsonMode`) recovery on the same model.
 */
export function isResponseFormatSchemaError(err: unknown): boolean {
  const rawMsg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : String(err ?? "");
  return /invalid\s+(?:json\s+)?schema\s+for\s+response_format|response_format.*(?:invalid|not\s+supported|unsupported)|json_schema.*(?:invalid|not\s+supported)/i.test(
    rawMsg,
  );
}

/**
 * Produces a compact one-line JSON contract summary from a normalized JSON Schema
 * for fallback `jsonMode` (`{ type: "json_object" }`) prompts.
 */
export function buildCompactSchemaInstruction(
  schema: Record<string, unknown>,
): string {
  const describeNode = (node: unknown, depth = 0): string => {
    if (!isPlainObject(node) || depth > 3) return "unknown";
    if (Array.isArray(node.enum)) {
      return node.enum.map((v) => JSON.stringify(v)).join("|");
    }
    if (node.type === "array") {
      return `[${describeNode(node.items, depth + 1)}]`;
    }
    if (node.type === "object" || isPlainObject(node.properties)) {
      const props = isPlainObject(node.properties) ? node.properties : {};
      const req = new Set(
        Array.isArray(node.required)
          ? node.required.filter((r): r is string => typeof r === "string")
          : [],
      );
      const entries = Object.entries(props).map(
        ([k, v]) =>
          `${k}${req.has(k) ? "" : "?"}: ${describeNode(v, depth + 1)}`,
      );
      return `{ ${entries.join(", ")} }`;
    }
    return typeof node.type === "string" ? node.type : "string";
  };

  return `Return valid JSON matching this schema: ${describeNode(schema)}`.slice(
    0,
    900,
  );
}
