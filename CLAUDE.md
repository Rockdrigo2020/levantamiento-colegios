## ECC (principal)

ECC (`ecc@ecc`, v2.2.3, instalado a nivel usuario desde github.com/affaan-m/ECC) es el arnés principal de trabajo en este proyecto. Prioriza sus skills, agentes y hooks antes que flujos ad hoc. Para reconfigurar usa `/ecc:configure-ecc` dentro de Claude Code. Las reglas de graphify siguen vigentes.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
