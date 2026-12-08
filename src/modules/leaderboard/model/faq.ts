/*
  Author: Runor Ewhro
  description: the leaderboard's questions and answers, in the dev's own words
               (notices.txt is the source), and which of them each page asks
               first. answers play a few sentences at a time.
*/

import type { View } from './view'

export interface Faq { q: string; a: string }

export const FAQ: readonly Faq[] = [
  {
    "q": "why is the rank or scoring this way?",
    "a": "scoring is pretty complex because it tries its best to be fair to everyone and to your build. i score your build against the build context that best suits it. what does this mean? NO, it doesn't mean it's incorrect, and NO, it doesn't mean someone can get a score they didn't deserve. i can't ask everyone how they choose to play phrolova, and i won't, bc some of you all are not ok. jokes aside, you could play phrolova in a team where she might want more res skill dmg bonus as opposed to atk% or atk (idk and idc if that'll ever be true, this is only an example), and this may change how you choose to build your phrolova, which means it wouldn't be fair to you if your build were scored against a particular team your build would do badly in. bc of this, i made multiple build contexts, a handpicked selection of team and weapon options based on what could significantly impact your score (for instance, there's no use scoring 2 teams where the only difference is lily instead of verina when they give essentially the same thing to non-echo teams). you might be wondering, \"say, as the awesome, wonderful dev that you are, why don't you just perform some computer wizardry and automatically do every single possible team and rotation? oh oh, and also make it fair and reliable. make no mistakes!\" i'm flattered, but no, i'm not some god or claude, nor am i a magician. so that you don't wait an hour for your build to be scored, i run most of the heavy part on my own computer and upload the data. if i were to consider every situation, i'd be running the processes on my computer for a year, so no. \"oh no, but there has to be a way.\" when you think of one, sir albert einstein, do tell. i'm all ears."
  },
  {
    "q": "why do i have to submit a build with some weird-looking code?",
    "a": "so i can be sure you didn't edit it. instead of asking \"but why would anyone go through that trouble?\", you could go make a sandwich and, idk, go enjoy the scenery outside. if it CAN happen, it will, and i will not accept that."
  },
  {
    "q": "why is the leaderboard scoring different from the app (showcase)?",
    "a": "simply put, it uses a different rotation entirely. the leaderboard scorer uses a precise, complex and carefully crafted TEAM rotation run over 4 loops, including everything you would do in that rotation given the team. the app (showcase) scorer uses a simplified PERSONAL rotation that isn't practical and is far from accurate. it's built to be a somewhat cheap simulation that scores your build easily, with less time and fewer resources. can't you just make the app score as complex as the leaderboard's? i can't, unless you want me to also restrict the team options to the leaderboard's, because i carefully crafted the rotations for specific teams. so please don't ask me about this, ever."
  },
  {
    "q": "why did you choose these specific teams and weapons? also, why a max of 5 teams and 4 weapons?",
    "a": "each team and weapon requires a significant amount of processing power and time to score and maintain, so much that i wouldn't be able to handle more of them. before you ask, no, i didn't choose them randomly, and no, i didn't pick them based on popularity. i picked them based on how significantly they'd impact a build's score. when 2 teams are too alike, i pick the one with the highest dps. for weapons, i include their signature, a standard weapon (maybe), a 4-star weapon (maybe) and the next best weapons with primary stats not already covered by those, depending on their usefulness for the resonator. please don't ask me about this, and no, i won't simply \"add\" or \"replace\" a team just because you prefer it or it's subjectively popular. my time and cpu aren't free."
  },
  {
    "q": "why don't some resonators have boards so we can get their scores?",
    "a": "because i'm not confident about their rotations on different teams, nor do i have sufficient data to author action sequences for them. sufficient data includes exact hit timings, frames, cancel windows, effect and status durations, effects and statuses in general, resource accumulation, hit resource gains and much more. no, i can't just formulate, assume, fabricate or will into being any of what i stated above, so please don't ask me to. once i have sufficient data to add a new board, i may then do so."
  },
  {
    "q": "claim a UID... what...?",
    "a": "yes, you need to state that you own the UID you wish to manage. but i need to be very sure it's you, and to do this i use the same ugly wuwabot card you're so used to seeing. you don't know this, but when requested from kuro, it also tells me the day and time that unique build had its card generated. this means if i ask you to generate a new one within... say 15 minutes, i'm 90% sure no one other than you will be able to do that, so that's proof enough. BUT BE WARNED, you HAVE to change the build before generating it, bc if you generate a build you've already generated before, it reuses the same date and time as the first card of THAT build. so you could generate one within 15 minutes but the date shows it was generated 1 year ago; that's because you hadn't changed the build in-game in the year since you last generated it."
  }
]

// the questions about each page, asked first there
const HERE: Record<View['page'], readonly number[]> = {
  board: [0, 3, 2],
  boards: [4, 0],
  activity: [1, 5],
  profiles: [5, 1],
  player: [5, 1],
  me: [5, 1],
  staff: [],
}

export const askedHere = (page: View['page']): readonly number[] => HERE[page]

// this page's questions, then the rest in the order they were written
export function faqOrder(page: View['page']): number[] {
  const here = HERE[page]
  return [...here, ...FAQ.map((_, i) => i).filter((i) => !here.includes(i))]
}

// an answer split at sentence ends (an ellipsis is not one), then packed into lines of up to `max` characters
export function faqLines(text: string, max = 230): string[] {
  const out: string[] = []
  for (const part of text.split(/(?<=[^.][.?!]["”)]?)\s+/)) {
    const last = out.length - 1
    if (last >= 0 && out[last].length + part.length < max) out[last] = `${out[last]} ${part}`
    else out.push(part)
  }
  return out
}
