import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import { RouteError } from '@/components/pwa/RouteError';
import { ProtectedRoute } from './ProtectedRoute';
import { LandingRoute } from './LandingRoute';
import { GuestRoute } from './GuestRoute';
import { ProfileGuard } from './ProfileGuard';
import { WorkspaceGuard } from './WorkspaceGuard';
import { AdminRoute } from './AdminRoute';
import { Spinner } from '@/components/ui/Spinner';
import { AppLayout } from '@/components/layout/AppLayout';
import { AuthLayout } from '@/components/layout/AuthLayout';
import { PublicLayout } from '@/components/layout/PublicLayout';
import { ContainerTabsFrame } from '@/components/containers/ContainerTabsFrame';
import { RootLayout } from '@/components/layout/RootLayout';

const Load = () => (
  <div className="flex h-screen items-center justify-center">
    <Spinner size="lg" />
  </div>
);

// E2E-12: container sub-pages keep the event title and tab bar.
const T = (C: React.LazyExoticComponent<() => JSX.Element | null>) => (
  <ContainerTabsFrame>{S(C)}</ContainerTabsFrame>
);

const S = (C: React.LazyExoticComponent<() => JSX.Element | null>) => (
  <Suspense fallback={<Load />}>
    <C />
  </Suspense>
);

// ── Auth Pages ──
const LoginPage = lazy(() => import('@/pages/auth/LoginPage'));
const SignupPage = lazy(() => import('@/pages/auth/SignupPage'));
const VerifyEmailPage = lazy(() => import('@/pages/auth/VerifyEmailPage'));
const ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('@/pages/auth/ResetPasswordPage'));
const CallbackPage = lazy(() => import('@/pages/auth/CallbackPage'));
const RegisterPage = lazy(() => import('@/pages/auth/RegisterPage'));

// ── Public Pages ──
const InvitePage = lazy(() => import('@/pages/public/InvitePage'));
const PublicContainerPage = lazy(() => import('@/pages/public/PublicContainerPage'));

// ── Workspace Pages ──
const WorkspaceSelectPage = lazy(() => import('@/pages/workspace/WorkspaceSelectPage'));
const CreateWorkspacePage = lazy(() => import('@/pages/workspace/CreateWorkspacePage'));

// ── Dashboard ──
const DashboardPage = lazy(() => import('@/pages/dashboard/DashboardPage'));

// ── Containers ──
const ContainerListPage = lazy(() => import('@/pages/containers/ContainerListPage'));
const ContainerDetailPage = lazy(() => import('@/pages/containers/ContainerDetailPage'));
const ContainerLedgerPage = lazy(() => import('@/pages/containers/ContainerLedgerPage'));
const ContainerTasksPage = lazy(() => import('@/pages/containers/ContainerTasksPage'));
const ContainerParticipantsPage = lazy(() => import('@/pages/containers/ContainerParticipantsPage'));
const ContainerCyclesPage = lazy(() => import('@/pages/containers/ContainerCyclesPage'));
const ContainerSummaryPage = lazy(() => import('@/pages/containers/ContainerSummaryPage'));

// ── Members ──
const MemberListPage = lazy(() => import('@/pages/members/MemberListPage'));
const MemberDetailPage = lazy(() => import('@/pages/members/MemberDetailPage'));
const MemberEngagementPage = lazy(() => import('@/pages/members/MemberEngagementPage'));

// ── Groups ──
const GroupsPage = lazy(() => import('@/pages/groups/GroupsPage'));

// ── Disputes ──
const DisputeListPage = lazy(() => import('@/pages/disputes/DisputeListPage'));
const DisputeDetailPage = lazy(() => import('@/pages/disputes/DisputeDetailPage'));

// ── Timeline ──
const TimelinePage = lazy(() => import('@/pages/timeline/TimelinePage'));

// ── Notifications ──
const NotificationsPage = lazy(() => import('@/pages/notifications/NotificationsPage'));

// ── Settings ──
const ProfileSettingsPage = lazy(() => import('@/pages/settings/ProfileSettingsPage'));
const WorkspaceSettingsPage = lazy(() => import('@/pages/settings/WorkspaceSettingsPage'));
const NotificationSettingsPage = lazy(() => import('@/pages/settings/NotificationSettingsPage'));

// ── Activities ──
const ActivitiesPage = lazy(() => import('@/pages/activities/ActivitiesPage'));

// ── Landing ──
const LandingPage = lazy(() => import('@/pages/landing/LandingPage'));

export const router = createBrowserRouter([
  // One pathless wrapper so every route shares a friendly error screen (offline / outdated
  // chunk / unexpected error) instead of React Router's default stack-trace page, and the
  // app-wide PWA notices (RootLayout).
  {
    element: <RootLayout />,
    errorElement: <RouteError />,
    children: [
  // ── 1. LANDING PAGE (public, no layout) ──
  {
    path: '/',
    element: <LandingRoute />,
    children: [
      { index: true, element: S(LandingPage) },
    ],
  },

  // ── 2. AUTH ROUTES ──
  {
    element: <AuthLayout />,
    children: [
      // Signed-in users who open these are sent on to the app (see GuestRoute).
      {
        element: <GuestRoute />,
        children: [
          { path: '/login', element: S(LoginPage) },
          { path: '/signup', element: S(SignupPage) },
        ],
      },
      { path: '/signup/verify-email', element: S(VerifyEmailPage) },
      { path: '/auth/forgot-password', element: S(ForgotPasswordPage) },
      { path: '/auth/reset-password', element: S(ResetPasswordPage) },
      { path: '/auth/callback', element: S(CallbackPage) },
      { path: '/register', element: S(RegisterPage) },
    ],
  },

  // ── 3. PUBLIC ROUTES (invites, public events) ──
  {
    element: <PublicLayout />,
    children: [
      { path: '/invite/:token', element: S(InvitePage) },
      { path: '/event/:publicToken', element: S(PublicContainerPage) },
    ],
  },

  // ── 4. PROTECTED ROUTES (requires login) ──
  {
    element: <ProtectedRoute />,
    children: [
      {
        element: <ProfileGuard />,
        children: [
          { path: '/workspace/select', element: S(WorkspaceSelectPage) },
          { path: '/workspace/create', element: S(CreateWorkspacePage) },
          {
            element: <WorkspaceGuard />,
            children: [
              {
                element: <AppLayout />,
                children: [
                  { path: '/app/dashboard', element: S(DashboardPage) },
                  { path: '/app/containers', element: S(ContainerListPage) },
                  { path: '/app/containers/:id', element: S(ContainerDetailPage) },
                  { path: '/app/activities', element: S(ActivitiesPage) },
                  { path: '/app/containers/:id/ledger', element: T(ContainerLedgerPage) },
                  { path: '/app/containers/:id/tasks', element: T(ContainerTasksPage) },
                  { path: '/app/containers/:id/summary', element: T(ContainerSummaryPage) },
                  { path: '/app/members', element: S(MemberListPage) },
                  { path: '/app/members/:id', element: S(MemberDetailPage) },
                  { path: '/app/members/engagement', element: S(MemberEngagementPage) },
                  { path: '/app/timeline', element: S(TimelinePage) },
                  { path: '/app/notifications', element: S(NotificationsPage) },
                  { path: '/app/settings/profile', element: S(ProfileSettingsPage) },
                  { path: '/app/settings/notifications', element: S(NotificationSettingsPage) },
                  // Not admin-only: the person who raised a dispute follows its
                  // notification here. The API allows only them and admins.
                  { path: '/app/disputes/:id', element: S(DisputeDetailPage) },
                  {
                    element: <AdminRoute />,
                    children: [
                      { path: '/app/containers/:id/participants', element: T(ContainerParticipantsPage) },
                      { path: '/app/containers/:id/cycles', element: T(ContainerCyclesPage) },
                      { path: '/app/groups', element: S(GroupsPage) },
                      { path: '/app/disputes', element: S(DisputeListPage) },
                      { path: '/app/settings/workspace', element: S(WorkspaceSettingsPage) },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },

  // ── 5. FALLBACK ──
  { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);