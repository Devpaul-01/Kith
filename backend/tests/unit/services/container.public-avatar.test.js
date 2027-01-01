'use strict';

jest.mock('../../../src/config/supabase', () => ({ supabaseAdmin: { from: jest.fn() }, supabase: {} }));
jest.mock('../../../src/services/storage.service', () => ({ downloadAvatarImage: jest.fn() }));
jest.mock('../../../src/services/avatar.service', () => ({
  storedAvatars: jest.fn(),
  isAllowedExternalUrl: (v) => v.startsWith('https://'),
}));
jest.mock('../../../src/queues', () => ({ getQueue: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({}));
jest.mock('../../../src/services/audit.service', () => ({}));

const { supabaseAdmin } = require('../../../src/config/supabase');
const { downloadAvatarImage } = require('../../../src/services/storage.service');
const { storedAvatars } = require('../../../src/services/avatar.service');
const { getPublicAvatar } = require('../../../src/services/container.service');

const PARTICIPANT = '11111111-1111-4111-8111-111111111111';
const container = { id: 'c1', workspace_id: 'w1', status: 'active', public_show_names: true };

let queries;
function given({ event = container, participant = { workspace_member_id: 'm1' } } = {}) {
  const make = (data) => {
    const q = { select: jest.fn(() => q), eq: jest.fn(() => q), is: jest.fn(() => q), maybeSingle: jest.fn(async () => ({ data, error: null })) };
    return q;
  };
  queries = { containers: make(event), container_participants: make(participant) };
  supabaseAdmin.from.mockImplementation((table) => queries[table]);
}

const request = (participantId = PARTICIPANT) => getPublicAvatar({ publicToken: 'tok', participantId });
const image = { buffer: Buffer.from('x'), contentType: 'image/png' };

beforeEach(() => {
  jest.clearAllMocks();
  storedAvatars.mockResolvedValue(new Map([['m1', 'users/u1/avatars/a.png']]));
  downloadAvatarImage.mockResolvedValue(image);
});

describe('services/container.service getPublicAvatar', () => {
  it("serves the listed contributor's own picture, applying the public-page filters", async () => {
    given();
    await expect(request()).resolves.toBe(image);
    expect(downloadAvatarImage).toHaveBeenCalledWith('users/u1/avatars/a.png');
    expect(storedAvatars).toHaveBeenCalledWith('w1', ['m1']);
    const q = queries.container_participants;
    expect(q.eq).toHaveBeenCalledWith('container_id', 'c1');
    expect(q.eq).toHaveBeenCalledWith('exclude_from_public', false);
    expect(q.eq).toHaveBeenCalledWith('money_enabled', true);
  });

  it.each([
    ['the link is unknown', { event: null }],
    ['the event is archived', { event: { ...container, status: 'archived' } }],
    ['names are hidden', { event: { ...container, public_show_names: false } }],
    ['the participant is not publicly listed', { participant: null }],
  ])('refuses when %s', async (_label, setup) => {
    given(setup);
    await expect(request()).rejects.toThrow('Picture not found');
    expect(downloadAvatarImage).not.toHaveBeenCalled();
  });

  it('refuses a malformed id without querying', async () => {
    given();
    await expect(request('../../etc')).rejects.toThrow('Picture not found');
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });

  it('is not found when the member has no shareable picture', async () => {
    given();
    storedAvatars.mockResolvedValue(new Map());
    await expect(request()).rejects.toThrow('Picture not found');
  });

  it('redirects to a Google-hosted picture', async () => {
    given();
    storedAvatars.mockResolvedValue(new Map([['m1', 'https://lh3.googleusercontent.com/a']]));
    await expect(request()).resolves.toEqual({ redirect: 'https://lh3.googleusercontent.com/a' });
  });
});
