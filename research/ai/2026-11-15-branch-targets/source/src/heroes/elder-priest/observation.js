export default {
  dreamCardId: {
    type: "card",
    visibility: "public",
    default: null,
  },
  dreamFace: {
    type: "enum",
    visibility: "owner",
    default: null,
  },
  revealedFace: {
    type: "enum",
    visibility: "public",
    default: null,
  },
  enterDreamUsed: {
    type: "boolean",
    visibility: "public",
    default: false,
  },
  enteringDream: {
    type: "boolean",
    visibility: "public",
    default: false,
  },
  damagedEnemies: {
    type: "players",
    visibility: "public",
    default: [],
  },
};
