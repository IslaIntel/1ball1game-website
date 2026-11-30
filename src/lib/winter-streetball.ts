import type { PlayerInfo } from "@/lib/registration";

/** Program facts shown on the Winter confirmation screen and in the welcome email. */
export const WINTER_STREETBALL = {
  name: "Winter Streetball at Lemon Road",
  dates: "Weeks of Nov 30th – Jan 18th (Make up week of Jan 25th)",
  intro:
    "Winter Streetball at Lemon Road provides a fast-paced, indoor free-play environment designed to encourage creativity, quick decision-making, and confidence on the ball. Structured around small-sided games in the gym, the program allows players to compete and experiment naturally away from the pressure of regular league play. Professional coaches oversee every session, using the flow of the games to guide technical development and keep the environment fun and competitive.",
  details: [
    {
      label: "Eligible players",
      value: "2nd, 3rd, and 4th graders, and 5th grade boys",
    },
    {
      label: "Session format",
      value:
        "1-hour blocks, organized into age and gender-specific groups to ensure a fair and balanced playing environment.",
    },
    { label: "Location", value: "Lemon Road Elementary Gym" },
    {
      label: "Coaching",
      value:
        "Led by professional coaches focused on facilitating safe, fluid gameplay and providing in-the-moment instruction.",
    },
  ],
} as const;

export type WinterSession = {
  id: string;
  day: string;
  time: string;
  group: string;
  /** Primary grade for single-grade sessions; combined sessions list all grades in `grades`. */
  grade: string;
  /** When set, players in any listed grade (and matching gender) may join this session. */
  grades?: readonly string[];
  gender: string;
};

export const WINTER_SCHEDULE: { day: string; sessions: WinterSession[] }[] = [
  {
    day: "Monday",
    sessions: [
      { id: "winter-2026-mon-1700-2g", day: "Monday", time: "5–6 pm", group: "5th grade boys", grade: "5th Grade", gender: "Male" },
      { id: "winter-2026-mon-1800-2b", day: "Monday", time: "6–7 pm", group: "2nd grade boys", grade: "2nd Grade", gender: "Male" },
    ],
  },
  {
    day: "Wednesday",
    sessions: [
      {
        id: "winter-2026-wed-1700-4g",
        day: "Wednesday",
        time: "5–6 pm",
        group: "4th grade boys",
        grade: "4th Grade",
        gender: "Male",
      },
      { id: "winter-2026-wed-1800-4b", day: "Wednesday", time: "6–7 pm", group: "4th grade boys", grade: "4th Grade", gender: "Male" },
    ],
  },
  {
    day: "Thursday",
    sessions: [
      { id: "winter-2026-thu-1700-3g", day: "Thursday", time: "5–6 pm", group: "3rd grade girls", grade: "3rd Grade", gender: "Female" },
      { id: "winter-2026-thu-1800-3b", day: "Thursday", time: "6–7 pm", group: "3rd grade boys", grade: "3rd Grade", gender: "Male" },
    ],
  },
];

/** All six sessions, in schedule order. Session IDs match the capacity sheet. */
export const WINTER_SESSIONS: WinterSession[] = WINTER_SCHEDULE.flatMap((day) => day.sessions);

export function winterSessionById(id: string | undefined) {
  return WINTER_SESSIONS.find((s) => s.id === id) ?? null;
}

export function winterSessionGrades(session: WinterSession): readonly string[] {
  return session.grades ?? [session.grade];
}

export function winterSessionIsMultiGrade(session: WinterSession) {
  return winterSessionGrades(session).length > 1;
}

export function winterSessionMatchesPlayer(
  session: WinterSession,
  player: Pick<PlayerInfo, "grade" | "gender">,
) {
  if (player.gender && session.gender !== player.gender) return false;
  if (!player.grade) return true;
  return winterSessionGrades(session).includes(player.grade);
}

/** Sessions a player in this grade can join (both groups for that grade). */
export function winterSessionsForGrade(grade: string) {
  return WINTER_SESSIONS.filter((s) => winterSessionGrades(s).includes(grade));
}

/**
 * The weekly session a player attends: the one the parent picked, or, when no
 * session was picked, the one that matches grade and gender.
 */
/**
 * Wednesday 5–6 pm used to be 4th and 5th grade girls. That group is canceled.
 * The same session id is now the 4th grade boys team. A saved girls signup must
 * be rejected, not moved onto the boys team.
 */
export const CANCELED_SESSION_MESSAGE =
  "This session has been canceled. No payment was taken.";

const FORMER_WEDNESDAY_GIRLS_GRADES = ["4th Grade", "5th Grade"];

export function isCanceledGirlsSelection(
  player: Pick<PlayerInfo, "grade" | "gender" | "sessionId">,
) {
  if (player.sessionId !== "winter-2026-wed-1700-4g") return false;
  if (player.gender !== "Female") return false;
  return !player.grade || FORMER_WEDNESDAY_GIRLS_GRADES.includes(player.grade);
}

export function sessionSelectionError(
  player: Pick<PlayerInfo, "grade" | "gender" | "sessionId">,
) {
  if (!player.sessionId) return "Choose a weekly session.";
  const session = winterSessionById(player.sessionId);
  if (!session) return "Choose a weekly session.";
  if (winterSessionMatchesPlayer(session, player)) return null;
  if (isCanceledGirlsSelection(player)) return CANCELED_SESSION_MESSAGE;
  return "Choose a session that matches this player’s grade and gender.";
}

/** The first session problem that should stop checkout before any charge. */
export function checkoutSessionError(
  players: readonly Pick<PlayerInfo, "grade" | "gender" | "sessionId">[],
) {
  const errors: string[] = [];
  for (const player of players) {
    const error = sessionSelectionError(player);
    if (error) errors.push(error);
  }
  return errors.find((error) => error === CANCELED_SESSION_MESSAGE) ?? errors[0] ?? null;
}

export function winterSessionFor(
  player: Pick<PlayerInfo, "grade" | "gender"> & { sessionId?: string },
) {
  const picked = winterSessionById(player.sessionId);
  if (picked) {
    return winterSessionMatchesPlayer(picked, player) ? picked : null;
  }
  const matches = WINTER_SESSIONS.filter((s) => winterSessionMatchesPlayer(s, player));
  return matches.length === 1 ? matches[0] : null;
}

export function winterSessionText(session: WinterSession) {
  return `${session.day}s, ${session.time} (${session.group})`;
}

export function winterSessionLabel(
  player: Pick<PlayerInfo, "grade" | "gender"> & { sessionId?: string },
) {
  const session = winterSessionFor(player);
  return session
    ? winterSessionText(session)
    : `${player.grade}: we'll email you to confirm the group`;
}