// components/layout/Sidebar.tsx
import { NavLink } from 'react-router-dom';
import { 
  LayoutDashboard, 
  Box, 
  Users, 
  Flag, 
  Clock, 
  Bell, 
  Settings, 
  Users2, 
  X,
  Building2,
  Activity,  // ← Add this import for Activities
  LogOut,
} from 'lucide-react';
import { cn } from '@/utils/cn';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useUIStore } from '@/store/uiStore';
import { useLogout } from '@/hooks/useLogout';
import { InstallAppButton } from '@/components/pwa/InstallAppButton';
import { IconButton } from '@/components/ui/IconButton';

export function Sidebar() {
  const isAdmin = useIsAdmin();
  const { workspace } = useWorkspace();
  const { sidebarOpen, setSidebarOpen } = useUIStore();
  const { logout, isLoggingOut } = useLogout();

  const links = [
    { to: '/app/dashboard', label: 'Dashboard', Icon: LayoutDashboard },
    { to: '/app/containers', label: 'Events & Pools', Icon: Box },
    { to: '/app/members', label: 'Members', Icon: Users },
    { to: '/app/timeline', label: 'Timeline', Icon: Clock },
    { to: '/app/notifications', label: 'Notifications', Icon: Bell },
    ...(isAdmin ? [
      { to: '/app/groups', label: 'Groups', Icon: Users2 },
      { to: '/app/disputes', label: 'Disputes', Icon: Flag },
    ] : []),
    // Profile Settings (always visible)
    { to: '/app/settings/profile', label: 'Profile', Icon: Settings },  // ← Changed from '/app/settings'
    // Workspace Settings (admin only)
    ...(isAdmin ? [
      { to: '/app/settings/workspace', label: 'Workspace', Icon: Building2 },
    ] : []),
    // Everyone; members get a limited view
    { to: '/app/activities', label: 'Activities', Icon: Activity },
  ];

  return (
    <>
      {sidebarOpen && (
        <div 
          className="fixed inset-0 bg-black/30 z-30 lg:hidden" 
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className={cn(
        'fixed top-0 left-0 h-full w-64 bg-white border-r border-border z-40 flex flex-col transition-transform duration-300',
        'lg:translate-x-0 lg:static lg:z-auto',
        sidebarOpen ? 'translate-x-0' : '-translate-x-full'
      )}>
        <div className="h-16 flex items-center justify-between px-5 border-b border-border">
          <span className="text-xl font-extrabold text-text-primary">
            ki<span className="text-primary">th</span>
          </span>
          <IconButton label="Close menu" className="lg:hidden" 
            onClick={() => setSidebarOpen(false)}>
            <X size={18} />
          </IconButton>
        </div>
        
        {workspace && (
          <div className="px-4 py-3 border-b border-border">
            <p className="text-xs text-text-secondary font-medium uppercase tracking-wider">
              Workspace
            </p>
            <p className="text-sm font-semibold text-text-primary truncate mt-0.5">
              {workspace.name}
            </p>
          </div>
        )}
        
        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {links.map(({ to, label, Icon }) => (
            <NavLink
              key={to}
              to={to}
              onClick={() => setSidebarOpen(false)}
              className={({ isActive }) => cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors',
                isActive 
                  ? 'bg-primary-light text-primary-hover' 
                  : 'text-text-secondary hover:bg-slate-100 hover:text-text-primary'
              )}
            >
              <Icon size={18} />
              {label}
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-border p-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          {/* Shown only while Kith isn't installed */}
          <InstallAppButton
            variant="ghost"
            fullWidth
            className="justify-start gap-3 px-3 py-2.5 font-medium [&>svg]:h-[18px] [&>svg]:w-[18px]"
          />
          <button
            type="button"
            onClick={logout}
            disabled={isLoggingOut}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-text-secondary transition-colors hover:bg-red-50 hover:text-danger-text disabled:opacity-50"
          >
            <LogOut size={18} />
            {isLoggingOut ? 'Logging out…' : 'Log out'}
          </button>
        </div>
      </aside>
    </>
  );
}