import { Link } from 'react-router-dom';
import { useState } from 'react';
import {
  ArrowRight,
  Menu,
  X,
  History,
  Users,
  ClipboardCheck,
  Archive,
  ShieldCheck,
  Flower2,
  Heart,
  PartyPopper,
  GraduationCap,
  Landmark,
  PiggyBank,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Reveal } from '@/components/landing/Reveal';
import { LedgerStrip } from '@/components/landing/LedgerStrip';
import { NestingDiagram } from '@/components/landing/NestingDiagram';
import { CurrencyBar } from '@/components/landing/CurrencyBar';
import { FaqAccordion } from '@/components/landing/FaqAccordion';
import { SectionEyebrow } from '@/components/landing/SectionEyebrow';
import { ChatVsKith } from '@/components/landing/ChatVsKith';
import { CycleAnimation } from '@/components/landing/CycleAnimation';
import { ActivityTimeline } from '@/components/landing/ActivityTimeline';
import { TaskStoryCards } from '@/components/landing/TaskStoryCards';
import { ScreenshotFrame } from '@/components/landing/ScreenshotFrame';
import { InstallAppButton } from '@/components/pwa/InstallAppButton';

const SCREENSHOTS = {
  dashboard: '/assets/landing/kith-dashboard-overview.png',
  cycles: '/assets/landing/kith-recurring-pool-cycles.png',
  members: '/assets/landing/kith-members-proxy.png',
  dispute: '/assets/landing/kith-dispute-resolution.png',
} as const;

const NAV_LINKS = [
  { label: 'How it works', href: '#how-it-works' },
  { label: 'Features', href: '#features' },
  { label: 'Security', href: '#security' },
  { label: 'FAQ', href: '#faq' },
];

const USE_CASES = [
  { icon: Flower2, title: 'Burial', desc: 'Share out the wake, service and reception, and record what each branch of the family gives.' },
  { icon: Heart, title: 'Wedding', desc: 'Track who is handling the hall, food and outfits, and what both families have contributed.' },
  { icon: PartyPopper, title: 'Reunion', desc: 'Set a target per person, then assign venue, accommodation and logistics.' },
  { icon: GraduationCap, title: 'Alumni project', desc: 'Keep set dues and project tasks where the executives can check them.' },
  { icon: Landmark, title: 'Union convention', desc: 'Coordinate a planning committee across branches, with a progress page for members abroad.' },
  { icon: PiggyBank, title: 'Family fund', desc: 'Run monthly support for parents or school fees, with unpaid amounts carried forward.' },
];

const TOOL_COMPARISON = [
  { title: 'Messaging apps', desc: 'Great for conversations. Not great for tracking commitments over time.' },
  { title: 'Spreadsheets', desc: 'Great for calculations. Not great for involving a whole family or committee.' },
  { title: 'Notes', desc: 'Great for personal reminders. Not great for shared coordination.' },
  { title: 'Kith', desc: 'For a chair, secretary or eldest sibling: tasks and money together, for committees with no paid staff.', highlight: true },
];

const MONEY_CARDS = [
  { title: 'Shared contribution progress', desc: 'See how close the group is to reaching the goal.' },
  { title: 'Transparent history', desc: "Every contribution becomes part of a shared record." },
  { title: 'Payment confirmation', desc: 'Members attach proof of payment and an admin confirms it.' },
  { title: 'A page you can share outside the family', desc: 'Generate a public link for an event or fund so extended relatives and friends can see progress toward the goal — you choose whether contributor names are shown.' },
];

const TRUST_POINTS = [
  { icon: History, title: 'Contribution History', description: "Every contribution becomes part of a running record — who gave, when, and what it was for. Nobody has to ask, and nobody has to remember." },
  { icon: Users, title: 'Shared Activity', description: "Admins and members work from the same live record, each seeing what their role allows." },
  { icon: ClipboardCheck, title: 'Clear Responsibilities', description: "Every task has an owner and a status, so it's always obvious what's done and what still needs attention." },
  { icon: Archive, title: 'Organized Records', description: "Receipts, notes, and updates stay attached to the event they belong to, instead of buried in a chat thread from months ago. Admins can review — and export — a full audit log of every change." },
];

function NavBar({ mobileOpen, setMobileOpen }: { mobileOpen: boolean; setMobileOpen: (v: boolean) => void }) {
  return (
    <header className="sticky top-0 z-50 border-b border-border/80 bg-white/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" className="flex items-center gap-1 text-xl font-extrabold tracking-tight text-text-primary">
          ki<span className="text-primary">th</span>
        </Link>

        <nav className="hidden items-center gap-8 md:flex">
          {NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href} className="text-sm font-medium text-text-secondary transition-colors hover:text-text-primary">
              {link.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-3 md:flex">
          <InstallAppButton />
          <Link to="/login" className="text-sm font-semibold text-text-secondary hover:text-text-primary transition-colors px-3 py-2">
            Log in
          </Link>
          <Link to="/signup">
            <Button size="sm">Get started free</Button>
          </Link>
        </div>

        <button
          type="button"
          onClick={() => setMobileOpen(!mobileOpen)}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-text-primary md:hidden"
          aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
          aria-expanded={mobileOpen}
        >
          {mobileOpen ? <X size={20} /> : <Menu size={20} />}
        </button>
      </div>

      {mobileOpen && (
        <div className="border-t border-border bg-white px-4 py-4 md:hidden">
          <nav className="flex flex-col gap-1">
            {NAV_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                onClick={() => setMobileOpen(false)}
                className="rounded-lg px-3 py-2.5 text-sm font-medium text-text-secondary hover:bg-surface-page hover:text-text-primary"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
            <InstallAppButton fullWidth />
            <Link to="/login" className="rounded-xl px-3 py-2.5 text-center text-sm font-semibold text-text-primary hover:bg-surface-page">
              Log in
            </Link>
            <Link to="/signup">
              <Button fullWidth size="sm">Get started free</Button>
            </Link>
          </div>
        </div>
      )}
    </header>
  );
}

export default function LandingPage() {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen bg-surface-page">
      <NavBar mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} />

      {/* ============ 1. HERO ============ */}
      <section className="relative overflow-hidden px-4 pt-16 pb-20 sm:px-6 sm:pt-24 sm:pb-28">
        <div
          className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[640px] opacity-60"
          style={{ background: 'radial-gradient(60% 50% at 50% 0%, rgba(37,99,235,0.10) 0%, rgba(37,99,235,0) 70%)' }}
          aria-hidden
        />
        <div className="mx-auto max-w-3xl text-center">
          <Reveal>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-3.5 py-1.5 text-xs font-semibold text-primary">
              For families, circles and committees
            </span>
          </Reveal>
          <Reveal delay={80}>
            <h1 className="mt-6 text-[2.5rem] font-extrabold leading-[1.08] tracking-tight text-text-primary sm:text-6xl sm:leading-[1.05]">
              Who’s doing what,
              <br />
              and who has paid?
            </h1>
          </Reveal>
          <Reveal delay={160}>
            <p className="mx-auto mt-6 max-w-xl text-lg leading-relaxed text-text-secondary">
              Kith runs the whole committee in one place: the tasks, the contributions and what’s been
              confirmed, in a record your family or committee can check. It never holds your money.
            </p>
          </Reveal>
          <Reveal delay={240}>
            <div className="mt-9 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Link to="/signup" className="w-full sm:w-auto">
                <Button size="lg" fullWidth className="sm:w-auto group">
                  Set up your event
                  <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
                </Button>
              </Link>
              <a href="#how-it-works" className="w-full sm:w-auto">
                <Button variant="secondary" size="lg" fullWidth className="sm:w-auto group">
                  See how it works
                </Button>
              </a>
            </div>
          </Reveal>
          <Reveal delay={300}>
            <p className="mt-4 text-xs text-text-secondary">Free to use. No card required.</p>
          </Reveal>
        </div>
      </section>

      {/* ============ USE CASES ============ */}
      <section aria-labelledby="use-cases-title" className="border-y border-border bg-white px-4 py-12 sm:px-6">
        <Reveal className="mx-auto max-w-5xl">
          <h2 id="use-cases-title" className="text-center text-xl font-extrabold tracking-tight text-text-primary">
            What are you organizing?
          </h2>
          <ul className="mt-7 grid gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
            {USE_CASES.map(({ icon: Icon, title, desc }) => (
              <li key={title} className="flex items-start gap-3">
                <Icon size={20} className="mt-0.5 shrink-0 text-primary" aria-hidden />
                <div>
                  <h3 className="text-sm font-bold text-text-primary">{title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-text-secondary">{desc}</p>
                </div>
              </li>
            ))}
          </ul>
        </Reveal>
      </section>

      {/* ============ 2. THE PROBLEM ============ */}
      <section className="px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-4xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <SectionEyebrow pillar="neutral">The Problem</SectionEyebrow>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
              Running an event shouldn’t depend on memory and group chats.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-text-secondary">
              Someone reminds relatives about contributions. Someone tracks who's paid. Someone answers the
              same question twice. Not because people don’t care, but because they were never given the right tools.
            </p>
          </Reveal>
          <Reveal delay={120} className="mt-14">
            <ChatVsKith />
          </Reveal>
        </div>
      </section>

      {/* ============ 3. WHY EXISTING TOOLS BREAK DOWN ============ */}
      <section className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <SectionEyebrow pillar="neutral">A different kind of tool</SectionEyebrow>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
              The problem isn’t your people. It’s the tools.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-text-secondary">
              Messaging apps are great for conversations. Spreadsheets are great for calculations. But families and committees
              don't just communicate — they coordinate, and that takes structure.
            </p>
          </Reveal>
          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {TOOL_COMPARISON.map((c, i) => (
              <Reveal key={c.title} delay={i * 90}>
                <div
                  className={
                    c.highlight
                      ? 'h-full rounded-2xl border border-primary/30 bg-primary/[0.04] p-6'
                      : 'h-full rounded-2xl border border-border bg-white p-6 shadow-card'
                  }
                >
                  <h3 className={c.highlight ? 'text-base font-bold text-primary' : 'text-base font-bold text-text-primary'}>
                    {c.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-text-secondary">{c.desc}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============ 4. HOW KITH WORKS ============ */}
      <section id="how-it-works" className="px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-16">
            <Reveal>
              <SectionEyebrow pillar="neutral">How it works</SectionEyebrow>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
                One list for the work. One record for the money.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                A <strong className="text-text-primary">Workspace</strong> is your family or committee. Inside it, a{' '}
                <strong className="text-text-primary">Container</strong> is whatever you're coordinating. Inside
                that, the <strong className="text-text-primary">Ledger</strong> is the honest record of every
                contribution. Nothing floats outside this structure.
              </p>
              <Link to="/signup" className="mt-7 inline-flex">
                <Button className="group">
                  Set up your workspace
                  <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
                </Button>
              </Link>
            </Reveal>
            <Reveal delay={120}>
              <NestingDiagram />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 6. TASKS ============ */}
      <section id="features" className="px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <SectionEyebrow pillar="responsibility">Tasks</SectionEyebrow>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
              Paste your checklist. Give every task one owner.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-text-secondary">
              Add up to 50 tasks at once, assign them and set due dates. People attach a photo or PDF as
              proof, an admin confirms the work is done, and overdue tasks are flagged every night.
            </p>
          </Reveal>
          <Reveal delay={120} className="mt-14">
            <TaskStoryCards />
          </Reveal>
        </div>
      </section>

      {/* ============ 5. FINANCIAL COORDINATION ============ */}
      <section className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <SectionEyebrow pillar="money">Money, recorded together</SectionEyebrow>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
              Know where the money stands.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-text-secondary">
              Admins see who has paid, what is outstanding and what is due next. Members see their own
              entries and the overall progress. Kith records the money and never touches it.
            </p>
          </Reveal>
          <Reveal delay={120} className="mt-14">
            <LedgerStrip />
          </Reveal>
          <Reveal className="mt-8 text-center">
            <CurrencyBar />
            <p className="mt-3 text-xs text-text-secondary">
              A few examples. Kith supports other currencies too, for contributors wherever they live.
            </p>
          </Reveal>
          <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {MONEY_CARDS.map((c, i) => (
              <Reveal key={c.title} delay={i * 90}>
                <div className="h-full rounded-2xl border border-border bg-white p-6 shadow-card">
                  <h3 className="text-base font-bold text-text-primary">{c.title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-text-secondary">{c.desc}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ============ 7. RECURRING FAMILY COMMITMENTS ============ */}
      <section className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-16">
            <Reveal>
              <SectionEyebrow pillar="money">Some commitments never end</SectionEyebrow>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
                Some commitments come round every month. Kith remembers them for you.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Monthly healthcare support. Education funds. Community obligations. Instead of recreating
                everything from scratch every month, Kith keeps recurring coordination running smoothly so
                everyone always knows what's next.
              </p>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Reminders go out automatically before a payment is due, and again if it's missed — so admins
                aren't the ones chasing people down. And if someone falls behind, Kith doesn't quietly mark
                them as paid: the unpaid amount carries forward and is added to what they owe next cycle, so
                the record always matches what actually happened.
              </p>
            </Reveal>
            <Reveal delay={120}>
              <ScreenshotFrame
                src={SCREENSHOTS.cycles}
                alt="A Kith recurring pool showing the current and past monthly cycles, with a per-participant breakdown of paid, pending, and overdue contributions, including an automatic carry-forward from the previous cycle"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 8. INCLUDE EVERY FAMILY MEMBER ============ */}
      <section className="px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-16">
            <Reveal>
              <SectionEyebrow pillar="responsibility">Inclusion</SectionEyebrow>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
                Include people who never open the app.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Not everyone wants an account. Grandma Ruth has never opened the app once — but a
                trusted family member can act on her behalf, fully audited, so she's still part of every
                celebration and every fund.
              </p>
            </Reveal>
            <Reveal delay={120}>
              <ScreenshotFrame
                src={SCREENSHOTS.members}
                alt="The Kith members list for a family workspace, showing nine members including two admins and two proxy members — Baby Kayode managed by Mom, and Grandma Adaeze managed by Dad"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 9. SHARED HISTORY ============ */}
      <section className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-16">
            <Reveal delay={120} className="order-2 lg:order-1">
              <ActivityTimeline />
            </Reveal>
            <Reveal className="order-1 lg:order-2">
              <SectionEyebrow pillar="trust">Shared history</SectionEyebrow>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
                A shared history you can always come back to.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Birthdays become anniversaries. Healthcare support continues for years. Kith keeps everything
                organized so you always know what happened, when, and who was involved.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 10. DASHBOARD ============ */}
      <section id="dashboard" className="px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <SectionEyebrow pillar="neutral">The dashboard</SectionEyebrow>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
              Know what needs your attention the moment you open Kith.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-text-secondary">
              Overdue contributions, open disputes, pending confirmations, active events, upcoming deadlines —
              everything important, visible at a glance.
            </p>
          </Reveal>
          <Reveal delay={120} className="mt-14">
            <ScreenshotFrame
              src={SCREENSHOTS.dashboard}
              alt="The Kith dashboard showing member counts, overdue contributions, open disputes, pending confirmations, active events with funding progress, and upcoming deadlines for a family workspace"
            />
          </Reveal>
        </div>
      </section>

      {/* ============ 11. AUTOMATION ============ */}
      <section className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <div className="grid gap-14 lg:grid-cols-2 lg:items-center lg:gap-16">
            <Reveal>
              <SectionEyebrow pillar="money">Quiet automation</SectionEyebrow>
              <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">
                The little things happen automatically, so nobody has to remember everything.
              </h2>
              <p className="mt-4 text-base leading-relaxed text-text-secondary">
                Imagine your family contributes toward your parents' monthly healthcare. Nobody has to remember
                to recreate the contribution every month — Kith keeps the process moving, and everyone
                simply continues supporting each other.
              </p>
            </Reveal>
            <Reveal delay={120}>
              <CycleAnimation />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 12. TRUST / TRANSPARENCY ============ */}
      <section id="security" className="bg-text-primary px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-5xl">
          <Reveal className="mx-auto max-w-xl text-center">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-blue-300">
              <History size={14} /> Transparency
            </span>
            <h2 className="mt-3 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              Everyone stays informed. Nobody has to guess.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-slate-300">
              Trust isn't a promise Kith makes — it's what happens naturally when every contribution,
              task, and update has a clear, visible home.
            </p>
          </Reveal>

          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {TRUST_POINTS.map((point, i) => {
              const Icon = point.icon;
              return (
                <Reveal key={point.title} delay={i * 100}>
                  <div className="h-full rounded-2xl border border-white/10 bg-white/[0.04] p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 text-blue-300">
                      <Icon size={20} strokeWidth={2.25} />
                    </div>
                    <h3 className="mt-4 text-base font-bold text-white">{point.title}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-slate-300">{point.description}</p>
                  </div>
                </Reveal>
              );
            })}
          </div>

          <div className="mt-14 grid gap-10 lg:grid-cols-2 lg:items-center lg:gap-14">
            <Reveal>
              <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-widest text-blue-300">
                <ShieldCheck size={14} /> Disagreements, handled properly
              </span>
              <h3 className="mt-3 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                When someone questions a contribution, it becomes a resolved record — not a WhatsApp argument.
              </h3>
              <p className="mt-4 text-base leading-relaxed text-slate-300">
                A contributor can raise a dispute on their own ledger entry. Every admin is notified immediately,
                notes get added as the conversation develops, and a resolution — with a reason attached —
                becomes part of the permanent record. Nothing is quietly deleted or edited away.
              </p>
            </Reveal>
            <Reveal delay={120}>
              <ScreenshotFrame
                src={SCREENSHOTS.dispute}
                alt="A resolved Kith dispute: Uncle Bayo questioned a ₦10,000 carry-forward balance, Mom asked for clarification, and Uncle Bayo confirmed the amount was correct after checking his bank app"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* ============ 13. FAQ ============ */}
      <section id="faq" className="bg-white px-4 py-20 sm:px-6 sm:py-28">
        <div className="mx-auto max-w-3xl">
          <Reveal className="text-center">
            <h2 className="text-3xl font-extrabold tracking-tight text-text-primary sm:text-4xl">Questions, answered plainly</h2>
          </Reveal>
          <Reveal delay={100} className="mt-10">
            <FaqAccordion />
          </Reveal>
        </div>
      </section>

      {/* ============ 14. FINAL CTA ============ */}
      <section className="px-4 py-20 sm:px-6 sm:py-28">
        <Reveal className="mx-auto max-w-4xl overflow-hidden rounded-3xl bg-primary px-6 py-14 text-center shadow-card-hover sm:px-16">
          <h2 className="text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            Who’s doing what, and who has paid?
            <br className="hidden sm:block" />
            Answer both from one place.
          </h2>
          <p className="mx-auto mt-4 max-w-lg text-base leading-relaxed text-blue-100">
            Bring your checklist and member list, and set up your next burial, wedding, reunion or project.
          </p>
          <Link to="/signup" className="mt-8 inline-flex">
            <Button size="lg" className="!bg-white !text-primary hover:!bg-blue-50 group">
              Create your workspace
              <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" />
            </Button>
          </Link>
        </Reveal>
      </section>

      {/* ============ 15. FOOTER ============ */}
      <footer className="border-t border-border bg-white px-4 py-12 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-6 sm:flex-row">
          <div className="flex items-center gap-1 text-lg font-extrabold tracking-tight text-text-primary">
            ki<span className="text-primary">th</span>
          </div>
          <nav className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            {NAV_LINKS.map((link) => (
              <a key={link.href} href={link.href} className="text-sm text-text-secondary hover:text-text-primary">
                {link.label}
              </a>
            ))}
            <Link to="/login" className="text-sm text-text-secondary hover:text-text-primary">Log in</Link>
          </nav>
          <p className="text-xs text-text-secondary">Questions? kithnoreply@gmail.com</p>
        </div>
        <p className="mt-6 text-center text-xs text-text-secondary">© {new Date().getFullYear()} Kith. Built for families and committees.</p>
      </footer>
    </div>
  );
}
