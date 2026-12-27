// Audit F01: the person who raised a dispute must be able to open it (their
// notification links to /app/disputes/:id), while the workspace-wide list stays
// admin-only. This walks the real route table rather than a copy of it.
import { describe, it, expect } from 'vitest';
import { isValidElement, type ReactNode } from 'react';
import { router } from './index';
import { AdminRoute } from './AdminRoute';
import { ProtectedRoute } from './ProtectedRoute';
import { WorkspaceGuard } from './WorkspaceGuard';

interface RouteNode { path?: string; element?: ReactNode; children?: RouteNode[] }

/** The element types wrapping `path`, outermost first, or null if no such route. */
function guardsFor(routes: RouteNode[], path: string, chain: unknown[] = []): unknown[] | null {
  for (const r of routes) {
    const next = isValidElement(r.element) ? [...chain, r.element.type] : chain;
    if (r.path === path) return next;
    const found = r.children ? guardsFor(r.children, path, next) : null;
    if (found) return found;
  }
  return null;
}

const routes = router.routes as unknown as RouteNode[];

describe('dispute routes', () => {
  it('the dispute detail page is reachable by members (not behind AdminRoute)', () => {
    const guards = guardsFor(routes, '/app/disputes/:id');
    expect(guards).not.toBeNull();
    expect(guards).not.toContain(AdminRoute);
  });

  it('the dispute detail page still requires a signed-in workspace member', () => {
    const guards = guardsFor(routes, '/app/disputes/:id');
    expect(guards).toContain(ProtectedRoute);
    expect(guards).toContain(WorkspaceGuard);
  });

  it('the workspace-wide dispute list stays admin-only', () => {
    expect(guardsFor(routes, '/app/disputes')).toContain(AdminRoute);
  });
});
