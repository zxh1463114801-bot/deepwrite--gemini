'use strict';

const guidance = 'On external.stale_revision, call read_document again for the same target. Reconsider your edit against the latest text and use that read response revision as baseRevision. Never reuse an old baseRevision, blindly retry the previous content, or claim the rejected write was saved. If you cannot continue, explain the error to the user.';

function toolErrorCode(reply) {
  if (!reply?.result?.isError) return undefined;
  for (const item of reply.result.content || []) {
    const code = item.type === 'text' && typeof item.text === 'string'
      ? item.text.match(/^external\.[a-z_]+(?=[:\s]|$)/)?.[0] : undefined;
    if (code) return code;
  }
}

function addRevisionGuidance(request, reply) {
  if (request.method === 'tools/list' && Array.isArray(reply?.result?.tools)) {
    return { ...reply, result: { ...reply.result, tools: reply.result.tools.map(tool =>
      tool.name === 'write_document'
        ? { ...tool, description: `${tool.description || ''}\n${guidance}` }
        : tool) } };
  }
  if (request.method === 'tools/call' && request.params?.name === 'write_document' &&
      toolErrorCode(reply) === 'external.stale_revision') {
    return { ...reply, result: { ...reply.result,
      content: [...reply.result.content, { type: 'text', text: guidance }] } };
  }
  return reply;
}

module.exports = { addRevisionGuidance, toolErrorCode };
