jest.mock('../../../src/config/supabase', () => ({ supabaseAdmin: { from: jest.fn() }, supabase: {} }));

const { updateWorkspace } = require('../../../src/services/workspace.service');
const { updateWorkspaceSchema } = require('../../../src/validators/workspace.validator');

const WS = '11111111-1111-4111-8111-111111111111';

test('the validator accepts the storage path the app sends', () => {
  expect(() => updateWorkspaceSchema.parse({ avatar_url: `workspaces/${WS}/workspace-avatars/1-a.png` })).not.toThrow();
});

test.each([
  'workspaces/other/workspace-avatars/1-a.png',
  'https://evil.example/x.png',
])('refuses %s', async (avatar_url) => {
  await expect(updateWorkspace({ workspaceId: WS, data: { avatar_url }, actorCtx: {} })).rejects.toThrow();
});
