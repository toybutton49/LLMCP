// Offline stand-in for `ddgs mcp`: speaks newline-delimited JSON-RPC over stdio with canned results.
import readline from 'node:readline';

const RESULTS = {
  'subject documentation': [
    { title: 'Documentation', href: 'https://docs.example.org/guide', body: 'A guide to the requested subject.' },
    { title: 'Documentation mirror', href: 'https://docs.example.org/guide?utm_source=ddgs', body: 'Duplicate tracking URL.' },
    { title: 'Unsafe link', href: 'javascript:alert(1)', body: 'Must be dropped.' },
    { title: 'Subject handbook', href: 'https://university.example.org/handbook', body: 'Academic reference' }
  ],
  'subject reference details': [
    { title: 'Documentation', href: 'https://docs.example.org/guide', body: 'Short introduction to the subject.' }
  ],
  'example finding': [
    { title: 'Example finding', href: 'https://example.com/article', body: 'Example finding details' }
  ],
  'grand rapids current temperature': [
    { title: 'Grand Rapids Weather', href: 'https://weather.example.org/grand-rapids', body: 'Check current conditions.' }
  ],
  example: [],
  'offline grounding fallback test': [
    { title: 'Grounding fallback', href: 'https://grounding.example.invalid/page', body: 'Offline grounding fallback test snippet used when the page cannot be fetched.' }
  ],
  flaky: [
    { title: 'Flaky recovered', href: 'https://flaky.example.org/', body: 'Returned only for explicitly named backends.' }
  ]
};

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake-ddgs', version: '0' } } });
    return;
  }
  if (message.method !== 'tools/call') return;
  const { name, arguments: args } = message.params;
  if (name !== 'search_text') {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Unknown tool ${name}` } });
    return;
  }
  if (args.query === 'crash') process.exit(3);
  if (args.query === 'provider-down') {
    send({ jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: 'No results found.' }] } });
    return;
  }
  if (args.query === 'flaky' && args.backend === 'auto') {
    send({ jsonrpc: '2.0', id: message.id, result: { isError: true, content: [{ type: 'text', text: 'No results found.' }] } });
    return;
  }
  if (args.query.startsWith('echo ')) {
    send({ jsonrpc: '2.0', id: message.id, result: { structuredContent: { result: [{ title: 'Echo', href: 'https://echo.example.org/', body: JSON.stringify(args) }] } } });
    return;
  }
  send({ jsonrpc: '2.0', id: message.id, result: { content: [], structuredContent: { result: RESULTS[args.query] ?? [] } } });
});
