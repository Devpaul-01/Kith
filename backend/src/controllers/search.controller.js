// src/controllers/search.controller.js
//
// Thin HTTP adapter: parse request, call service, format response,
// forward errors. Query-building/escaping/shaping logic lives in
// services/search.service.js.

const { withMemberAvatars } = require('../services/avatar.service');
const { success } = require('../utils/response');
const searchService = require('../services/search.service');

async function searchWorkspace(req, res, next) {
  try {
    const { workspaceId } = req.params;
    const { results, query } = await searchService.searchWorkspace({
      workspaceId,
      query: req.query.q,
      limit: req.query.limit,
    });

    // Events share the result list, so only member ids are looked up.
    const people = await withMemberAvatars(workspaceId, results.filter((r) => r.type === 'member'), { id: 'avatar_url' });
    const byId = new Map(people.map((p) => [p.id, p]));
    success(res, { results: results.map((r) => (r.type === 'member' ? byId.get(r.id) : r)), query });
  } catch (err) { next(err); }
}

module.exports = {
  searchWorkspace,
};
