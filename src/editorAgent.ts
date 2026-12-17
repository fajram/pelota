// MCP clients can sign cards with a product name or their protocol identifier.
export function editorAgent(name: string): 'Cursor' | 'VS Code' | undefined {
  if (/cursor|grok[ -]?build/i.test(name)) return 'Cursor'
  if (/visual studio code|vs[ -]?code/i.test(name)) return 'VS Code'
}
