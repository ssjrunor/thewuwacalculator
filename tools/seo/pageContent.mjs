/*
  Author: Runor Ewhro
  description: the readable body each page ships in its html before the app starts: a heading, what the page does, and
               the questions people search for. readers without javascript, search engines that do not run it, ai
               crawlers and link previews all read this. the app replaces it when it mounts.
*/

const tool = (name, href, text) => ({ name, href, text })

export const TOOLS = [
  tool('Modulation: damage calculator and build planner', '/modulation',
    'Set a Resonator\'s level, Resonance Chain, weapon, Echoes and teammates, then read final stats, skill damage and a build score.'),
  tool('Rotation: team DPS calculator', '/rotation',
    'Build a team rotation step by step, simulate it and read damage per member, per skill and over time.'),
  tool('Optimizer: Echo optimizer', '/optimizer',
    'Search your saved Echoes or theoretical ones for the highest-damage build for one skill or a whole rotation.'),
  tool('Suggestions: main stats, Echo sets and weapons', '/suggestions',
    'Rank Echo main stats, Sonata sets and weapons by the damage each one adds to your build.'),
  tool('Showcase: build card maker', '/showcase',
    'Turn a build into a Seal or Classic showcase card and export it as an image.'),
  tool('Leaderboards: top builds ranked', '/leaderboard',
    'Real player builds read from Kuro build cards, simulated across team and weapon scenarios and ranked per Resonator.'),
  tool('Docs: damage, scoring and optimizer math', '/docs',
    'Every step behind build scores, Echo scores, Crit Value, Tune Break, negative effects and the optimizer search.'),
  tool('Guides: how to use each page', '/guides',
    'Illustrated, step-by-step guides for every page of the app.'),
]

export const NOT_AFFILIATED = 'thewuwacalculator is a free, fan-made tool. It is not affiliated with or endorsed by Kuro Games. Wuthering Waves and its characters and art belong to Kuro Games.'

const SCORE_ANSWER = 'A build score compares your build\'s damage with three generated references for the same Resonator, weapon, team and rotation: 0% is the build with no Echoes, 100% is a realistic well-invested Echo build, and 200% is the maximum. Scores can go past 100%. Scoring uses level 90, maxed skills and a level 100 enemy with 20% resistance so every score is comparable.'

export const pages = {
  '/': {
    h1: 'thewuwacalculator: Wuthering Waves calculator, Echo optimizer and leaderboards',
    lead: [
      'thewuwacalculator is a free, fan-made toolkit for Wuthering Waves. It calculates a Resonator\'s stats and damage, simulates whole team rotations, searches for the best Echoes, ranks main stats, Echo sets and weapons by damage, makes showcase build cards, and ranks real player builds on leaderboards.',
      'Everything runs in your browser. No account is needed, your builds stay on your device, and an optional Google Drive backup keeps them across devices.',
    ],
    toolList: true,
    sections: [
      {
        h2: 'Built on the game\'s damage formula',
        p: [
          'Damage comes from the same pieces the game uses: base stats and bonuses, skill multipliers, damage bonuses and amplification, Crit, and the enemy\'s defense and resistance. Team buffs, weapon passives, Sonata set effects and main Echo effects are applied where the game applies them.',
          'The docs write out the build score, Echo score, Crit Value, Tune Break and negative effect math, and how the optimizer searches.',
        ],
      },
    ],
    resonatorList: true,
    faq: [
      ['What is thewuwacalculator?', 'thewuwacalculator is a free Wuthering Waves damage calculator, build planner, Echo optimizer, rotation simulator and build leaderboard, made by a fan of the game.'],
      ['Is thewuwacalculator free?', 'Yes. Every tool is free and needs no account. Builds are saved in your browser, with an optional Google Drive backup.'],
      ['How do I find the best Echoes for my character?', 'Open the Optimizer, pick the skill or rotation to maximize, and search your saved Echoes or theoretical ones. Suggestions ranks main stats, Sonata sets and weapons by the damage each one adds.'],
      ['What is a build score?', SCORE_ANSWER],
      ['How do the leaderboards rank builds?', 'Each submitted build is read from its Kuro build card, simulated in a fixed set of team and weapon scenarios for its Resonator, and ranked on that Resonator\'s board by its best build score.'],
      ['Is thewuwacalculator made by Kuro Games?', 'No. It is a fan-made tool and is not affiliated with Kuro Games.'],
    ],
  },

  '/modulation': {
    h1: 'Wuthering Waves damage calculator and build planner',
    lead: [
      'Modulation is where a build is made and measured. Choose a Resonator and set its level, Resonance Chain, skill levels and trace nodes, its weapon and rank, five Echoes with their main stats, substats and Sonata sets, and the teammates whose buffs reach it.',
      'The page reads back the build\'s final stats, the damage of every skill, the effects that apply and a build score with its grade.',
    ],
    sections: [
      {
        h2: 'What you can read',
        list: [
          'Final ATK, HP, DEF, Energy Regen, Crit Rate, Crit DMG and every damage bonus',
          'Damage of each skill, with and without Crit and on average',
          'A build score against 0%, 100% and 200% reference builds, and its grade',
          'Echo scores and Crit Value for each Echo and the whole loadout',
          'Which team, weapon, Echo and set effects are active',
        ],
      },
      {
        h2: 'Then improve it',
        p: ['Send the build to the Optimizer to search for better Echoes, to Suggestions to rank main stats, sets and weapons, to Rotation to measure a full team rotation, or to Showcase to make a build card.'],
      },
    ],
    faq: [
      ['How do I calculate my damage in Wuthering Waves?', 'Pick your Resonator in Modulation, enter its weapon, Echoes and teammates, and read each skill\'s damage. You can import a build card instead of typing it in.'],
      ['What does the build score mean?', SCORE_ANSWER],
      ['Does it include team buffs?', 'Yes. Teammates, their weapons, Outro skills, Sonata sets and main Echoes add the buffs that reach the selected Resonator.'],
    ],
  },

  '/optimizer': {
    h1: 'Wuthering Waves Echo optimizer',
    lead: [
      'The Optimizer finds the Echo build that deals the most damage. Choose a target, one skill or a whole rotation, then search the Echoes you have saved or theoretical Echoes with ideal rolls.',
      'Searches run on your GPU when the browser supports it, covering billions of combinations in seconds, and fall back to the CPU otherwise.',
    ],
    sections: [
      {
        h2: 'Search settings',
        list: [
          'Target a single skill or a full rotation total',
          'Search saved Echoes (inventory) or theoretical Echoes',
          'Set stat limits such as minimum Energy Regen or Crit Rate',
          'Filter Sonata sets and lock the main Echo',
          'Preview any result on your build before equipping it',
        ],
      },
    ],
    faq: [
      ['What is the best Echo build for my character?', 'It depends on the weapon, team and rotation. Run the Optimizer with your own setup and it ranks the Echo combinations by damage for that exact setup.'],
      ['Can it use the Echoes I already have?', 'Yes. Inventory search only uses Echoes saved in your Echo inventory. Theory search uses ideal Echoes to show what to farm for.'],
      ['How does the optimizer work?', 'It turns the build into fixed damage templates and scores every legal Echo combination against them. The Optimizer Engine docs explain each step.'],
    ],
  },

  '/rotation': {
    h1: 'Wuthering Waves rotation and team DPS calculator',
    lead: [
      'Rotation simulates a whole team. Add skills in order, set conditions and loops, run it, and read damage per member, per skill and along a timeline.',
      'Save rotations, share them as links, and compare saved rotations side by side.',
    ],
    sections: [
      {
        h2: 'What a rotation shows',
        list: [
          'Total team damage and each member\'s share',
          'Damage of every step, with the buffs active at that moment',
          'A timeline of the run, loops included',
          'Tune Break and negative effect damage where the team uses them',
        ],
      },
    ],
    faq: [
      ['How do I calculate team DPS in Wuthering Waves?', 'Build the team\'s rotation in Rotation and run it. The result gives damage per rotation for the team and each member.'],
      ['Can I share a rotation?', 'Yes. Saved rotations can be shared as a link and imported by anyone using the app.'],
    ],
  },

  '/suggestions': {
    h1: 'Wuthering Waves main stat, Echo set and weapon suggestions',
    lead: [
      'Suggestions answers "what should I change?". It ranks Echo main stats, Sonata sets and weapons by how much damage each one adds to your build for the target you choose, and lets you preview any option on the build before applying it.',
    ],
    sections: [
      {
        h2: 'What it ranks',
        list: [
          'Main stat layouts for your Echo costs',
          'Sonata set combinations',
          'Weapons your Resonator can use',
        ],
      },
    ],
    faq: [
      ['Which main stats should I use?', 'Open Suggestions with your build and target. It lists main stat layouts from most to least damage for that setup.'],
      ['Which weapon is best for my character?', 'The weapon list in Suggestions ranks every weapon your Resonator can use by the damage it adds to your build and rotation.'],
    ],
  },

  '/showcase': {
    h1: 'Wuthering Waves build card maker',
    lead: [
      'Showcase turns a build into a card to share: Resonator art, stats, weapon, Echoes, team and build score. Choose the Seal or Classic card, change its look, edit the build from the card itself and export an image.',
    ],
    faq: [
      ['How do I make a Wuthering Waves build card?', 'Set up the build in Modulation, open Showcase, pick a card style and export the image.'],
    ],
  },

  '/leaderboard': {
    h1: 'Wuthering Waves leaderboards',
    lead: [
      'The leaderboards rank real player builds for every Resonator. Submit a Kuro build card link and the build is read from the card, simulated in a fixed set of team and weapon scenarios for its Resonator, and ranked by its best build score.',
      'Every scenario result is kept, so each board can be filtered by team and weapon and each build has a full breakdown: stats, Crit Value, damage per rotation and the buffs it received.',
    ],
    sections: [
      {
        h2: 'How builds are scored',
        p: [
          'Scoring sets every build to level 90 with maxed skills and fights a level 100 enemy with 20% resistance, so a build\'s place reflects its Echoes, weapon and Resonance Chain rather than its levels. DPR is the scored Resonator\'s damage per rotation.',
        ],
      },
    ],
    boardList: true,
    faq: [
      ['How do I get on the leaderboard?', 'Submit the link to your Kuro build card on the leaderboard. The build is read, scored and placed on its Resonator\'s board.'],
      ['Why are builds ranked by score instead of damage?', 'A score compares the build with references made for the same team and weapon, so builds in different scenarios can be ranked fairly.'],
    ],
  },

  '/leaderboard/boards': {
    h1: 'Wuthering Waves character leaderboards',
    lead: ['Pick a Resonator to see its best builds, ranked by build score, with each build\'s Echoes, weapon, team and stats.'],
    boardList: true,
  },

  '/leaderboard/profiles': {
    h1: 'Wuthering Waves player profiles',
    lead: ['Players on the leaderboards and their ranked builds. Open a profile to see every build a player has submitted and where each one stands.'],
  },

  '/docs': {
    h1: 'Wuthering Waves damage formula, build score and optimizer docs',
    lead: ['How thewuwacalculator does its math, written out step by step with the formulas used in the app.'],
    docList: true,
  },

  '/guides': {
    h1: 'How to use thewuwacalculator',
    lead: ['Illustrated guides for every page of the app, from the first build to the optimizer.'],
    guides: true,
  },

  '/changelog': {
    h1: 'thewuwacalculator changelog',
    lead: ['New Resonators and weapons for each Wuthering Waves patch, new features and fixes.'],
    changelog: true,
  },

  '/privacy': {
    h1: 'Privacy policy',
    lead: ['thewuwacalculator keeps your builds and settings in your browser. Google Drive backup is optional and stores your data in your own Drive.'],
  },

  '/terms': {
    h1: 'Terms of service',
    lead: ['thewuwacalculator is provided as is, without warranty. Results are simulations and can differ from the game.'],
  },

  '/calibration': {
    h1: 'Calibration',
    lead: ['Themes, wallpaper, fonts, Rover form, preferences, exports, Google Drive backup and local data.'],
  },
}

// docs topics: the search title and description each topic's own page uses
export const docTopicSeo = {
  'build-evaluation': {
    title: 'Wuthering Waves Build Score, Echo Score & Crit Value Explained',
    description: 'How thewuwacalculator scores a Wuthering Waves build against 0%, 100% and 200% reference builds, how Echo scores and stat weights work, and how Crit Value is counted.',
  },
  'optimizer-engine': {
    title: 'How the Wuthering Waves Echo Optimizer Works',
    description: 'How thewuwacalculator\'s Echo optimizer turns a build into damage templates, searches inventory and theoretical Echoes on the CPU and GPU, and ranks main stats, sets and weapons.',
  },
  'negative-effects': {
    title: 'Wuthering Waves Tune Break & Negative Effect Damage Formula',
    description: 'The Wuthering Waves damage formulas for level-based Tune Break and stack-based negative effects, with enemy multipliers, bonuses and Crit, as thewuwacalculator computes them.',
  },
}

// leaderboard board pages: one per resonator board, written from its name
export function boardPage(board, others) {
  return {
    h1: `${board.name} leaderboard`,
    lead: [
      `The best ${board.name} builds in Wuthering Waves, from real players, ranked by build score. Each build is read from its Kuro build card and simulated in ${board.name}'s team and weapon scenarios at level 90 with maxed skills.`,
      `Filter by team and weapon, and open any build to see its Echoes, weapon, stats, Crit Value and damage per rotation.`,
    ],
    sections: [
      {
        h2: `Rank your ${board.name}`,
        p: [`Submit your ${board.name} build card to see where it places, or plan a better one first.`],
        links: [
          [`${board.name} damage calculator`, '/modulation'],
          [`${board.name} Echo optimizer`, '/optimizer'],
          [`${board.name} main stat and weapon suggestions`, '/suggestions'],
        ],
      },
      {
        h2: `More ${board.attribute[0].toUpperCase()}${board.attribute.slice(1)} leaderboards`,
        links: others.map((other) => [`${other.name} leaderboard`, `/leaderboard/${other.slug}`]),
      },
    ],
    faq: [
      [`What is the best ${board.name} build?`, `The top of the ${board.name} leaderboard shows the highest-scoring ${board.name} builds players have submitted, with their Echoes, weapons and teams.`],
      [`How is a ${board.name} build scored?`, SCORE_ANSWER],
    ],
  }
}
