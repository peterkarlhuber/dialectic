// Convert an application schema into the "strict" dialect required by OpenAI structured outputs:
// every object lists all properties as required and forbids extras; optional properties become
// nullable. The application drops nulls (dropNulls) before validating against the ORIGINAL schema,
// so the normative contract stays spec/schemas/*.json.
type S = Record<string, unknown>;

export function toStrictSchema(schema: S): S {
  const walk = (node: unknown, optional = false): unknown => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return node;
    const n: S = { ...(node as S) };
    delete n.$id; delete n.$schema; delete n.uniqueItems; delete n.minLength; delete n.minimum; delete n.maximum;
    if (n.type === 'object' && n.properties && typeof n.properties === 'object') {
      const req = new Set((n.required as string[] | undefined) ?? []);
      const props: S = {};
      for (const [k, v] of Object.entries(n.properties as S)) props[k] = walk(v, !req.has(k));
      n.properties = props;
      n.required = Object.keys(props);
      n.additionalProperties = false;
    }
    if (n.items) n.items = walk(n.items);
    if (optional) {
      if (typeof n.type === 'string') n.type = [n.type, 'null'];
      else if (Array.isArray(n.enum)) n.enum = [...(n.enum as unknown[]), null];
    }
    return n;
  };
  return walk(schema) as S;
}
