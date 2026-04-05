import React from 'react';
import { RetroSession, User } from '../../types';

interface Props {
  session: RetroSession;
  currentUser: User;
  participantsCount: number;
  isFacilitator: boolean;
  updateSession: (updater: (session: RetroSession) => void) => void;
  onNext: () => void;
}

const HAPPINESS_EMOJIS = ['⛈️', '🌧️', '☁️', '🌤️', '☀️'];
const SAFETY_EMOJIS = ['😰', '😟', '😐', '😊', '😄'];
const SAFETY_LABELS = [
  'Not safe at all',
  'Somewhat unsafe',
  'Neutral',
  'Mostly safe',
  'Fully safe'
];

interface VoteHistogramProps {
  votes: number[];
  emojis: string[];
  voterCount: number;
  participantsCount: number;
}

const VoteHistogram: React.FC<VoteHistogramProps> = ({ votes, emojis, voterCount, participantsCount }) => {
  const histogram = [1, 2, 3, 4, 5].map((r) => votes.filter((v) => v === r).length);
  const maxVal = Math.max(...histogram, 1);
  return (
    <div className="w-full max-w-lg bg-white p-6 rounded-xl shadow-lg border border-slate-200">
      <div className="flex items-end justify-between h-48 space-x-4">
        {histogram.map((count, index) => (
          <div key={index} className="flex flex-col items-center flex-1 h-full justify-end">
            {count > 0 && (
              <div
                className="w-full bg-indigo-500 rounded-t-lg relative bar-anim"
                style={{ height: `${(count / maxVal) * 100}%` }}
              >
                <div className="absolute -top-6 left-1/2 transform -translate-x-1/2 font-bold text-indigo-700">
                  {count}
                </div>
              </div>
            )}
            <div className="mt-2 text-xl">{emojis[index]}</div>
          </div>
        ))}
      </div>
      <div className="text-center mt-4 text-slate-500 font-bold">
        {voterCount} / {participantsCount} participants voted
      </div>
    </div>
  );
};

interface CheckSectionProps {
  title: string;
  subtitle: string;
  emojis: string[];
  tooltips?: string[];
  myVote: number | undefined;
  votes: number[];
  voterCount: number;
  participantsCount: number;
  revealed: boolean;
  isFacilitator: boolean;
  onVote: (score: number) => void;
  onReveal: () => void;
}

const CheckSection: React.FC<CheckSectionProps> = ({
  title,
  subtitle,
  emojis,
  tooltips,
  myVote,
  votes,
  voterCount,
  participantsCount,
  revealed,
  isFacilitator,
  onVote,
  onReveal,
}) => (
  <div className="w-full flex flex-col items-center">
    <h2 className="text-2xl font-bold text-slate-800 mb-2">{title}</h2>
    <p className="text-slate-500 mb-8">{subtitle}</p>

    <div className="flex gap-4 mb-10">
      {[1, 2, 3, 4, 5].map((score) => (
        <button
          key={score}
          onClick={() => onVote(score)}
          title={tooltips?.[score - 1]}
          className={`text-6xl transition transform hover:scale-110 ${
            myVote === score
              ? 'opacity-100 scale-110 grayscale-0'
              : 'opacity-40 grayscale hover:grayscale-0'
          }`}
        >
          {emojis[score - 1]}
        </button>
      ))}
    </div>

    {!revealed ? (
      <div className="mb-2 text-center">
        <div className="text-lg font-bold text-slate-600 mb-2">
          {voterCount} / {participantsCount} voted
        </div>
        {isFacilitator && (
          <button
            onClick={onReveal}
            className="bg-indigo-600 text-white px-6 py-2 rounded-full font-bold shadow hover:bg-indigo-700"
          >
            Reveal Results
          </button>
        )}
      </div>
    ) : (
      <VoteHistogram
        votes={votes}
        emojis={emojis}
        voterCount={voterCount}
        participantsCount={participantsCount}
      />
    )}
  </div>
);

const WelcomePhase: React.FC<Props> = ({
  session,
  currentUser,
  participantsCount,
  isFacilitator,
  updateSession,
  onNext,
}) => {
  const happinessVotes = Object.values(session.happiness);
  const safetyVotes = Object.values(session.safety ?? {});

  return (
    <div className="flex flex-col items-center h-full p-8 overflow-y-auto gap-10">
      <div className="flex flex-col lg:flex-row items-start justify-center gap-10 w-full">
        <div className="flex-1 flex flex-col items-center min-w-0">
          <CheckSection
            title="Happiness Check"
            subtitle="How are you feeling about the last sprint?"
            emojis={HAPPINESS_EMOJIS}
            myVote={session.happiness[currentUser.id]}
            votes={happinessVotes}
            voterCount={Object.keys(session.happiness).length}
            participantsCount={participantsCount}
            revealed={!!session.settings.revealHappiness}
            isFacilitator={isFacilitator}
            onVote={(score) =>
              updateSession((draft) => {
                draft.happiness[currentUser.id] = score;
              })
            }
            onReveal={() =>
              updateSession((draft) => {
                draft.settings.revealHappiness = true;
              })
            }
          />
        </div>

        {/* Vertical divider on large screens, horizontal on small */}
        <div className="hidden lg:block self-stretch w-px bg-slate-200" />
        <div className="lg:hidden w-full max-w-lg border-t border-slate-200 mx-auto" />

        <div className="flex-1 flex flex-col items-center min-w-0">
          <CheckSection
            title="Safety Check"
            subtitle="How psychologically safe do you feel in this team?"
            emojis={SAFETY_EMOJIS}
            tooltips={SAFETY_LABELS}
            myVote={(session.safety ?? {})[currentUser.id]}
            votes={safetyVotes}
            voterCount={Object.keys(session.safety ?? {}).length}
            participantsCount={participantsCount}
            revealed={!!session.settings.revealSafety}
            isFacilitator={isFacilitator}
            onVote={(score) =>
              updateSession((draft) => {
                if (!draft.safety) draft.safety = {};
                draft.safety[currentUser.id] = score;
              })
            }
            onReveal={() =>
              updateSession((draft) => {
                draft.settings.revealSafety = true;
              })
            }
          />
        </div>
      </div>

      {isFacilitator && (
        <button
          onClick={onNext}
          className="bg-white text-slate-800 border border-slate-300 px-6 py-2 rounded-lg font-bold hover:bg-slate-50 shadow-sm"
        >
          Next Phase
        </button>
      )}
    </div>
  );
};

export default WelcomePhase;
