import { identity } from './inventory.js';

export const STARTER_DECKS = {
  Heart: {
    title: 'Thrill of the Hunt',
    cover: 'Heart/Lycanhead.png',
    main: {
      'Heart/Ursa Major.png': 2,
      'Heart/Wapiti.png': 2,
      'Blood/Altar Familiar.png': 3,
      'Blood/Graft.png': 3,
      'Blood/Box of Limbs.png': 3,
      'Heart/Ambush.png': 3,
      'Blood/Gloomtongue.png': 3,
      'Blood/Gravebind.png': 3,
      'Heart/Gravesworn Brawler.png': 3,
      'Blood/Jumpstart.png': 3,
      'Heart/Lycanhead.png': 3,
      'Heart/Rabid Hunt.png': 3,
      'Heart/Sky Tyrant.png': 3,
      'Heart/Venerable Alpha.png': 3,
    },
    resource: {
      'Resource/Common/Animal Carcass.png': 20,
    },
  },
  Brain: {
    title: 'Academia',
    cover: 'Brain/Neuron Dealer.png',
    main: {
      'Brain/Cruel Ruin.png': 2,
      'Brain/Defense Systems.png': 2,
      'Blood/Altar Familiar.png': 3,
      'Blood/Graft.png': 3,
      'Blood/Box of Limbs.png': 3,
      'Brain/Brain Blast.png': 3,
      'Blood/Cadaver Study.png': 3,
      'Blood/Resupply.png': 3,
      'Brain/Draw Upon the Well.png': 3,
      'Brain/Defense Engineer.png': 3,
      'Brain/The Amygdala.png': 3,
      'Brain/Neuron Dealer.png': 3,
      'Brain/Sigma Falls.png': 3,
      'Brain/Warden of Lost Memories.png': 3,
    },
    resource: {
      'Resource/Common/Deceased Intellectual.png': 20,
    },
  },
  Soul: {
    title: 'Burn Fast, Burn Bright',
    cover: 'Blood/Altar Familiar.png',
    main: {
      'Blood/Scant Messenger.png': 2,
      'Soul/Transient Malevolence.png': 2,
      'Blood/Altar Familiar.png': 3,
      'Blood/Graft.png': 3,
      'Blood/Box of Limbs.png': 3,
      'Soul/Bearer of the Banner.png': 3,
      'Soul/Divine Blessing.png': 3,
      'Soul/Entwined Shadows.png': 3,
      'Blood/Little Newt.png': 3,
      'Soul/Spirit Siphon.png': 3,
      'Soul/Summoning Circle.png': 3,
      'Soul/Symbol of Violence.png': 3,
      'Soul/Tower Witch.png': 3,
      'Soul/False Idol.png': 3,
    },
    resource: {
      'Resource/Common/Lesser Haunting.png': 20,
    },
  },
  Eye: {
    title: 'And Then There Was One',
    cover: 'Eye/The Myriad.png',
    main: {
      'Blood/Graveswap.png': 2,
      'Eye/The Myriad.png': 2,
      'Blood/Altar Familiar.png': 3,
      'Blood/Graft.png': 3,
      'Blood/Box of Limbs.png': 3,
      'Eye/Dimensional Weave.png': 3,
      'Eye/Eyeguy.png': 3,
      'Eye/Focus Lens.png': 3,
      'Blood/Follower of the Spiral.png': 3,
      'Eye/Grasp Possibility.png': 3,
      'Eye/Peer Through the Veil.png': 3,
      'Eye/Vigil Horizon.png': 3,
      "Blood/Death's Invitation.png": 3,
      'Eye/The Singularity.png': 3,
    },
    resource: {
      'Resource/Common/Lifeless Aberration.png': 20,
    },
  },
};

export function starterDecksUsingPath(rawPath) {
  const target = identity({ path: rawPath });
  if (!target) return [];
  const matches = [];
  for (const [key, starter] of Object.entries(STARTER_DECKS)) {
    const coverPath = identity({ path: starter.cover });
    if (
      Object.hasOwn(starter.main, target)
      || Object.hasOwn(starter.resource, target)
      || coverPath === target
    ) {
      matches.push(`${key} (${starter.title})`);
    }
  }
  return matches;
}
