import { AGENT_COURSE_ENDPOINT, AGENT_SEASON, agentDay } from "../../../shared/agentRanked";

type Course = { day: string; seed: number; offline?: true };
const key = "clawd-strike:" + AGENT_SEASON + ":course";
let current: { day: string; promise: Promise<Course> } | undefined;

function valid(course: Course | null, day: string): course is Course {
  return course?.day === day && Number.isSafeInteger(course.seed) && course.seed > 0 && course.seed <= 0xffffffff;
}

type Lookup = () => Promise<{ season: string; day: string; seed: number } | null>;

async function load(day: string, lookup?: Lookup): Promise<Course> {
  try {
    const saved: Course | null = JSON.parse(localStorage.getItem(key) ?? "null");
    if (valid(saved, day)) return saved;
  } catch { /* Storage is optional. */ }
  try {
    if (lookup) {
      const course = await lookup();
      if (course?.season === AGENT_SEASON && valid(course, day)) return { day, seed: course.seed };
    } else {
      const response = await fetch(AGENT_COURSE_ENDPOINT, {
        credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(3500),
      });
      if (response.ok) {
        const course = await response.json();
        if (course?.season === AGENT_SEASON && valid(course, day)) {
          const result = { day, seed: course.seed };
          try { localStorage.setItem(key, JSON.stringify(result)); } catch { /* Tab cache only. */ }
          return result;
        }
      }
    }
  } catch { /* Offline or out of requests. Local attempts still work. */ }
  // Pin this fallback to the tab for today. Never claim it is a ranked
  // course, persist it over a future successful lookup or retry every life.
  return { day, seed: Number(day.replaceAll("-", "")), offline: true };
}

export function trainingCourse(lookup?: Lookup): Promise<Course> {
  const day = agentDay();
  if (current?.day !== day) current = { day, promise: load(day, lookup) };
  return current.promise;
}
