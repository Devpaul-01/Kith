import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/utils/cn';

interface FaqItem {
  question: string;
  answer: string;
}

const FAQS: FaqItem[] = [
  {
    question: 'Does Kith hold our money?',
    answer:
      'No. Kith never touches or moves money — it’s a system of record. People still pay each other however they already do (bank transfer, mobile money, cash), and record it in Kith with proof of payment so everyone can see it was done.',
  },
  {
    question: 'Do my members need to sign up?',
    answer:
      'Not all of them. An admin can add someone as a proxy member and record contributions and tasks for them. Anyone who wants to see their own entries or upload proof joins with an invite link and creates an account.',
  },
  {
    question: 'Is Kith only for families?',
    answer:
      'No. It also suits alumni sets, town unions and event committees: groups that share tasks and contributions without paid staff.',
  },
  {
    question: 'What happens to someone who won’t use an app — a grandparent, or a baby being saved for?',
    answer:
      'You add them as a proxy member. They can have targets, appear in the ledger, and be included in every pool — but only an admin records on their behalf, and every one of those actions is separately logged so it’s always clear who acted for whom.',
  },
  {
    question: 'What if someone disagrees a payment happened, or the amount is wrong?',
    answer:
      'They raise a dispute directly on the entry. It’s flagged for every admin immediately, notes get added as the conversation develops, and an admin resolves it with a required explanation. Nothing is deleted — if a number needs to change, it’s posted as a correction, so the full history stays visible.',
  },
  {
    question: 'Who can see what each person has given?',
    answer:
      'Private by default. Admins see the full ledger and members see their own entries. You can generate a public progress page for an event. It never shows individual amounts, and you choose whether it lists names with paid or pending status.',
  },
  {
    question: 'What currencies does Kith support?',
    answer:
      "All of them. USD, GBP, EUR, NGN, GHS, KES, ZAR, INR, and CAD are just a few examples — each workspace can coordinate using whichever currency makes sense for them, so distance and different currencies never get in the way.",
  },
  {
    question: 'Does Kith send WhatsApp reminders?',
    answer:
      'No. Reminders arrive in the app, by push notification or by email. You can share your invite or progress link in your WhatsApp group.',
  },
  {
    question: 'Can we take our records out?',
    answer: 'Yes. Admins can export the ledger and tasks as CSV files.',
  },
  {
    question: 'What happens if nobody opens the app for a month?',
    answer:
      'Recurring pools keep running on their own. Cycles open and close on schedule, reminders go out before and after a due date, and unpaid balances can automatically carry forward — no one has to remember to operate it.',
  },
];

function FaqRow({ item, isOpen, onToggle }: { item: FaqItem; isOpen: boolean; onToggle: () => void }) {
  return (
    <div className="border-b border-border last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="flex w-full items-center justify-between gap-4 py-5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 rounded-lg"
      >
        <span className="text-[15px] font-semibold text-text-primary">{item.question}</span>
        <ChevronDown
          size={18}
          className={cn('shrink-0 text-text-secondary transition-transform duration-300', isOpen && 'rotate-180 text-primary')}
        />
      </button>
      <div
        className={cn('grid transition-all duration-300 ease-out', isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}
        style={{ display: 'grid' }}
      >
        <div className="overflow-hidden">
          <p className="pb-5 text-sm leading-relaxed text-text-secondary max-w-2xl">{item.answer}</p>
        </div>
      </div>
    </div>
  );
}

export function FaqAccordion() {
  const [openIndex, setOpenIndex] = useState<number | null>(0);
  return (
    <div className="rounded-2xl border border-border bg-white shadow-card px-5 sm:px-8">
      {FAQS.map((item, i) => (
        <FaqRow key={item.question} item={item} isOpen={openIndex === i} onToggle={() => setOpenIndex(openIndex === i ? null : i)} />
      ))}
    </div>
  );
}
