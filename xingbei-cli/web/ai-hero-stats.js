// Auto-generated from /Users/winxp/codex_doc/xingbei-ai/v37-bp-reports/vdraft-v2/hero-seat-report.md
// Model: V3.6-G07 (vdraft-v2, 70 heroes, 105,600 self-play records).

export const STANDARD_HERO_IDS = new Set(["windSwordmaster", "berserker", "marksman", "sealer", "magicalGirl", "assassin", "guardianAngel", "saint", "magicSwordsman", "holyLancer", "elementalist", "adventurer", "plagueMage", "adjudicator", "priest", "prayer", "sage", "talismanMaster", "brave", "swordEmperor", "fighter", "soulWarlock", "bloodWitch", "butterflyDancer", "redLotusKnight", "magicArcher", "magicLancer", "valkyrie", "heroicPuppet", "azureFlameWitch", "bard", "elfArcher", "yinYangMaster", "bloodSwordSpirit", "beastWarrior", "holyArcher", "moonGoddess", "battleMage", "witchHunter", "inquisitor", "templar", "starfallWitch", "nobleLady", "defiler", "mystic", "godEater", "barrierMaster", "headMaid", "chronicler", "cardinal"]);
export const SPECIAL_TRAINED_HERO_IDS = new Set(["mischiefGirl", "holyAdjudicator", "orchestraLeader", "swordChild", "slothGirl", "spiritTide", "gluttonousGirl", "trickAdventurer", "primalArcher", "trickHolyArcher", "enviousGirl", "ranger", "apprenticeProducer", "delinquentGirl", "curseTalisman", "greedyGirl", "holidayMage", "missionary", "heretic", "swordWitch", "elderPriest", "sinBishop"]);

export const AI_HERO_STATS_BY_MODEL = {
  "V3.6-G07": {
    meta: {
      baseLabel: "V3.6-G07",
      source: "V_draft v2 · CM 六席边际胜率",
      games: 105600,
      heroCount: 70,
    },
    heroes: {
  "swordChild": {
    "rank": 1,
    "meanWr": 62.3,
    "spread": 6.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 61.6,
      "blue1": 61.1,
      "blue2": 61.0,
      "red2": 64.4,
      "red3": 66.0,
      "blue3": 59.5
    }
  },
  "adventurer": {
    "rank": 2,
    "meanWr": 59.6,
    "spread": 3.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 59.6,
      "blue1": 58.4,
      "blue2": 59.0,
      "red2": 59.7,
      "red3": 62.3,
      "blue3": 58.8
    }
  },
  "azureFlameWitch": {
    "rank": 3,
    "meanWr": 59.3,
    "spread": 4.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 60.0,
      "blue1": 57.1,
      "blue2": 58.0,
      "red2": 61.4,
      "red3": 61.2,
      "blue3": 58.2
    }
  },
  "spiritTide": {
    "rank": 4,
    "meanWr": 58.3,
    "spread": 7.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 59.3,
      "blue1": 55.6,
      "blue2": 57.1,
      "red2": 61.1,
      "red3": 61.9,
      "blue3": 54.9
    }
  },
  "gluttonousGirl": {
    "rank": 5,
    "meanWr": 57.5,
    "spread": 4.7,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 57.2,
      "blue1": 56.0,
      "blue2": 55.6,
      "red2": 60.4,
      "red3": 60.2,
      "blue3": 55.7
    }
  },
  "trickAdventurer": {
    "rank": 6,
    "meanWr": 57.1,
    "spread": 5.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 58.3,
      "blue1": 54.3,
      "blue2": 56.0,
      "red2": 57.7,
      "red3": 60.2,
      "blue3": 56.2
    }
  },
  "barrierMaster": {
    "rank": 7,
    "meanWr": 57.1,
    "spread": 4.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 57.8,
      "blue1": 56.1,
      "blue2": 56.7,
      "red2": 58.4,
      "red3": 59.0,
      "blue3": 54.5
    }
  },
  "sealer": {
    "rank": 8,
    "meanWr": 57.1,
    "spread": 7.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 57.6,
      "blue1": 55.6,
      "blue2": 55.5,
      "red2": 58.4,
      "red3": 61.5,
      "blue3": 53.9
    }
  },
  "missionary": {
    "rank": 9,
    "meanWr": 56.8,
    "spread": 5.9,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 59.6,
      "blue1": 56.2,
      "blue2": 53.9,
      "red2": 59.2,
      "red3": 58.0,
      "blue3": 53.7
    }
  },
  "marksman": {
    "rank": 10,
    "meanWr": 55.6,
    "spread": 4.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 57.2,
      "blue1": 54.0,
      "blue2": 53.3,
      "red2": 57.5,
      "red3": 58.1,
      "blue3": 53.7
    }
  },
  "magicalGirl": {
    "rank": 11,
    "meanWr": 55.3,
    "spread": 5.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 56.3,
      "blue1": 53.2,
      "blue2": 53.2,
      "red2": 57.3,
      "red3": 58.4,
      "blue3": 53.5
    }
  },
  "slothGirl": {
    "rank": 12,
    "meanWr": 54.8,
    "spread": 4.9,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 55.3,
      "blue1": 52.5,
      "blue2": 53.0,
      "red2": 57.4,
      "red3": 57.2,
      "blue3": 53.6
    }
  },
  "defiler": {
    "rank": 13,
    "meanWr": 54.8,
    "spread": 4.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 55.4,
      "blue1": 53.1,
      "blue2": 54.5,
      "red2": 56.0,
      "red3": 57.2,
      "blue3": 52.5
    }
  },
  "swordWitch": {
    "rank": 14,
    "meanWr": 54.8,
    "spread": 4.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 55.5,
      "blue1": 54.3,
      "blue2": 53.2,
      "red2": 56.4,
      "red3": 56.7,
      "blue3": 52.5
    }
  },
  "greedyGirl": {
    "rank": 15,
    "meanWr": 53.8,
    "spread": 5.1,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 55.5,
      "blue1": 52.2,
      "blue2": 51.3,
      "red2": 56.4,
      "red3": 54.9,
      "blue3": 52.4
    }
  },
  "heretic": {
    "rank": 16,
    "meanWr": 53.6,
    "spread": 5.7,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 55.4,
      "blue1": 53.0,
      "blue2": 51.5,
      "red2": 56.1,
      "red3": 55.5,
      "blue3": 50.4
    }
  },
  "yinYangMaster": {
    "rank": 17,
    "meanWr": 53.4,
    "spread": 3.8,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 55.0,
      "blue1": 51.2,
      "blue2": 52.0,
      "red2": 54.7,
      "red3": 54.3,
      "blue3": 52.9
    }
  },
  "witchHunter": {
    "rank": 18,
    "meanWr": 53.3,
    "spread": 5.0,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 53.1,
      "blue1": 53.2,
      "blue2": 52.6,
      "red2": 56.3,
      "red3": 53.3,
      "blue3": 51.3
    }
  },
  "windSwordmaster": {
    "rank": 19,
    "meanWr": 52.8,
    "spread": 4.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 54.4,
      "blue1": 51.8,
      "blue2": 50.5,
      "red2": 53.9,
      "red3": 55.3,
      "blue3": 51.1
    }
  },
  "elementalist": {
    "rank": 20,
    "meanWr": 52.3,
    "spread": 5.1,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 55.1,
      "blue1": 50.6,
      "blue2": 50.0,
      "red2": 54.6,
      "red3": 53.4,
      "blue3": 50.2
    }
  },
  "fighter": {
    "rank": 21,
    "meanWr": 52.2,
    "spread": 8.0,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 52.5,
      "blue1": 51.8,
      "blue2": 51.8,
      "red2": 55.8,
      "red3": 53.7,
      "blue3": 47.8
    }
  },
  "assassin": {
    "rank": 22,
    "meanWr": 52.0,
    "spread": 3.6,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 54.2,
      "blue1": 50.6,
      "blue2": 50.8,
      "red2": 52.4,
      "red3": 52.8,
      "blue3": 51.5
    }
  },
  "holyLancer": {
    "rank": 23,
    "meanWr": 51.4,
    "spread": 5.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 52.5,
      "blue1": 49.2,
      "blue2": 51.0,
      "red2": 52.9,
      "red3": 54.1,
      "blue3": 48.8
    }
  },
  "holyAdjudicator": {
    "rank": 24,
    "meanWr": 51.3,
    "spread": 4.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 52.5,
      "blue1": 49.3,
      "blue2": 49.6,
      "red2": 52.7,
      "red3": 53.3,
      "blue3": 50.4
    }
  },
  "apprenticeProducer": {
    "rank": 25,
    "meanWr": 51.1,
    "spread": 5.2,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 52.3,
      "blue1": 50.0,
      "blue2": 49.0,
      "red2": 53.9,
      "red3": 52.7,
      "blue3": 48.7
    }
  },
  "berserker": {
    "rank": 26,
    "meanWr": 50.6,
    "spread": 5.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 51.8,
      "blue1": 49.6,
      "blue2": 48.9,
      "red2": 53.5,
      "red3": 52.0,
      "blue3": 48.1
    }
  },
  "delinquentGirl": {
    "rank": 27,
    "meanWr": 50.6,
    "spread": 4.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 52.1,
      "blue1": 48.5,
      "blue2": 48.8,
      "red2": 51.9,
      "red3": 53.3,
      "blue3": 49.0
    }
  },
  "ranger": {
    "rank": 28,
    "meanWr": 50.3,
    "spread": 4.4,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 51.6,
      "blue1": 49.5,
      "blue2": 48.0,
      "red2": 52.4,
      "red3": 51.1,
      "blue3": 49.2
    }
  },
  "enviousGirl": {
    "rank": 29,
    "meanWr": 50.2,
    "spread": 6.4,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 53.1,
      "blue1": 48.4,
      "blue2": 46.8,
      "red2": 51.7,
      "red3": 51.3,
      "blue3": 49.6
    }
  },
  "beastWarrior": {
    "rank": 30,
    "meanWr": 50.0,
    "spread": 3.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 50.4,
      "blue1": 48.9,
      "blue2": 49.2,
      "red2": 51.2,
      "red3": 51.7,
      "blue3": 48.4
    }
  },
  "holidayMage": {
    "rank": 31,
    "meanWr": 49.8,
    "spread": 5.2,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 51.9,
      "blue1": 47.0,
      "blue2": 48.7,
      "red2": 52.3,
      "red3": 51.3,
      "blue3": 47.9
    }
  },
  "inquisitor": {
    "rank": 32,
    "meanWr": 49.8,
    "spread": 2.6,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 49.5,
      "blue1": 49.4,
      "blue2": 49.2,
      "red2": 51.2,
      "red3": 50.9,
      "blue3": 48.6
    }
  },
  "cardinal": {
    "rank": 33,
    "meanWr": 49.7,
    "spread": 5.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 51.5,
      "blue1": 47.6,
      "blue2": 47.7,
      "red2": 50.9,
      "red3": 52.8,
      "blue3": 47.9
    }
  },
  "magicLancer": {
    "rank": 34,
    "meanWr": 49.6,
    "spread": 6.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 48.6,
      "blue1": 50.2,
      "blue2": 48.2,
      "red2": 53.1,
      "red3": 50.7,
      "blue3": 46.8
    }
  },
  "heroicPuppet": {
    "rank": 35,
    "meanWr": 49.6,
    "spread": 5.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 51.2,
      "blue1": 46.8,
      "blue2": 47.8,
      "red2": 49.3,
      "red3": 52.7,
      "blue3": 49.9
    }
  },
  "bloodSwordSpirit": {
    "rank": 36,
    "meanWr": 49.4,
    "spread": 4.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 50.2,
      "blue1": 50.3,
      "blue2": 46.6,
      "red2": 51.2,
      "red3": 51.3,
      "blue3": 46.7
    }
  },
  "plagueMage": {
    "rank": 37,
    "meanWr": 49.3,
    "spread": 5.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 50.7,
      "blue1": 47.3,
      "blue2": 47.3,
      "red2": 50.9,
      "red3": 52.2,
      "blue3": 47.5
    }
  },
  "orchestraLeader": {
    "rank": 38,
    "meanWr": 49.2,
    "spread": 3.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.2,
      "blue1": 47.2,
      "blue2": 48.5,
      "red2": 49.8,
      "red3": 50.7,
      "blue3": 48.5
    }
  },
  "soulWarlock": {
    "rank": 39,
    "meanWr": 49.0,
    "spread": 5.1,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.6,
      "blue1": 47.4,
      "blue2": 46.8,
      "red2": 51.9,
      "red3": 51.4,
      "blue3": 47.0
    }
  },
  "mischiefGirl": {
    "rank": 40,
    "meanWr": 48.7,
    "spread": 5.1,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 51.5,
      "blue1": 47.3,
      "blue2": 46.9,
      "red2": 50.0,
      "red3": 49.9,
      "blue3": 46.5
    }
  },
  "sage": {
    "rank": 41,
    "meanWr": 48.6,
    "spread": 6.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 49.6,
      "blue1": 45.8,
      "blue2": 48.2,
      "red2": 49.9,
      "red3": 51.7,
      "blue3": 46.4
    }
  },
  "guardianAngel": {
    "rank": 42,
    "meanWr": 48.3,
    "spread": 4.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.2,
      "blue1": 47.9,
      "blue2": 46.1,
      "red2": 48.8,
      "red3": 50.3,
      "blue3": 47.4
    }
  },
  "valkyrie": {
    "rank": 43,
    "meanWr": 47.9,
    "spread": 5.9,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.9,
      "blue1": 45.0,
      "blue2": 46.1,
      "red2": 48.3,
      "red3": 49.3,
      "blue3": 47.9
    }
  },
  "magicSwordsman": {
    "rank": 44,
    "meanWr": 47.8,
    "spread": 4.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 49.9,
      "blue1": 46.3,
      "blue2": 45.9,
      "red2": 49.7,
      "red3": 49.9,
      "blue3": 45.1
    }
  },
  "headMaid": {
    "rank": 45,
    "meanWr": 47.7,
    "spread": 4.4,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.5,
      "blue1": 46.1,
      "blue2": 46.2,
      "red2": 48.3,
      "red3": 48.8,
      "blue3": 46.6
    }
  },
  "battleMage": {
    "rank": 46,
    "meanWr": 47.6,
    "spread": 4.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 49.6,
      "blue1": 45.9,
      "blue2": 45.9,
      "red2": 48.8,
      "red3": 49.8,
      "blue3": 45.7
    }
  },
  "redLotusKnight": {
    "rank": 47,
    "meanWr": 47.6,
    "spread": 4.5,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.9,
      "blue1": 46.7,
      "blue2": 45.2,
      "red2": 49.7,
      "red3": 49.4,
      "blue3": 46.5
    }
  },
  "trickHolyArcher": {
    "rank": 48,
    "meanWr": 47.4,
    "spread": 4.2,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.6,
      "blue1": 46.9,
      "blue2": 45.3,
      "red2": 47.7,
      "red3": 48.6,
      "blue3": 46.5
    }
  },
  "nobleLady": {
    "rank": 49,
    "meanWr": 47.3,
    "spread": 6.2,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.5,
      "blue1": 45.8,
      "blue2": 43.8,
      "red2": 49.9,
      "red3": 49.7,
      "blue3": 45.1
    }
  },
  "moonGoddess": {
    "rank": 50,
    "meanWr": 47.1,
    "spread": 3.4,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 47.4,
      "blue1": 45.9,
      "blue2": 46.1,
      "red2": 48.2,
      "red3": 49.3,
      "blue3": 46.0
    }
  },
  "saint": {
    "rank": 51,
    "meanWr": 47.0,
    "spread": 3.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 46.9,
      "blue1": 47.8,
      "blue2": 46.4,
      "red2": 47.1,
      "red3": 48.6,
      "blue3": 45.5
    }
  },
  "curseTalisman": {
    "rank": 52,
    "meanWr": 46.6,
    "spread": 4.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.1,
      "blue1": 44.2,
      "blue2": 45.4,
      "red2": 46.3,
      "red3": 49.0,
      "blue3": 46.4
    }
  },
  "mystic": {
    "rank": 53,
    "meanWr": 46.6,
    "spread": 4.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 47.5,
      "blue1": 45.4,
      "blue2": 45.6,
      "red2": 46.4,
      "red3": 49.5,
      "blue3": 45.0
    }
  },
  "chronicler": {
    "rank": 54,
    "meanWr": 46.4,
    "spread": 4.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.3,
      "blue1": 44.0,
      "blue2": 46.0,
      "red2": 46.5,
      "red3": 48.5,
      "blue3": 45.1
    }
  },
  "talismanMaster": {
    "rank": 55,
    "meanWr": 46.4,
    "spread": 4.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.5,
      "blue1": 44.0,
      "blue2": 45.2,
      "red2": 46.6,
      "red3": 48.6,
      "blue3": 45.3
    }
  },
  "bloodWitch": {
    "rank": 56,
    "meanWr": 46.3,
    "spread": 5.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 47.7,
      "blue1": 43.8,
      "blue2": 44.9,
      "red2": 46.4,
      "red3": 49.2,
      "blue3": 45.8
    }
  },
  "swordEmperor": {
    "rank": 57,
    "meanWr": 46.2,
    "spread": 3.4,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.9,
      "blue1": 44.5,
      "blue2": 44.5,
      "red2": 47.7,
      "red3": 47.2,
      "blue3": 45.6
    }
  },
  "templar": {
    "rank": 58,
    "meanWr": 46.2,
    "spread": 4.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.0,
      "blue1": 45.6,
      "blue2": 44.3,
      "red2": 46.9,
      "red3": 49.0,
      "blue3": 44.3
    }
  },
  "starfallWitch": {
    "rank": 59,
    "meanWr": 46.0,
    "spread": 2.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 46.3,
      "blue1": 45.0,
      "blue2": 45.2,
      "red2": 47.3,
      "red3": 47.6,
      "blue3": 44.8
    }
  },
  "elfArcher": {
    "rank": 60,
    "meanWr": 46.0,
    "spread": 3.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.8,
      "blue1": 45.4,
      "blue2": 44.7,
      "red2": 47.1,
      "red3": 47.9,
      "blue3": 44.9
    }
  },
  "prayer": {
    "rank": 61,
    "meanWr": 45.3,
    "spread": 4.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 47.4,
      "blue1": 43.3,
      "blue2": 43.6,
      "red2": 45.5,
      "red3": 48.1,
      "blue3": 44.1
    }
  },
  "bard": {
    "rank": 62,
    "meanWr": 45.2,
    "spread": 5.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 46.2,
      "blue1": 43.5,
      "blue2": 42.8,
      "red2": 45.8,
      "red3": 48.4,
      "blue3": 44.5
    }
  },
  "holyArcher": {
    "rank": 63,
    "meanWr": 45.1,
    "spread": 2.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 46.1,
      "blue1": 45.1,
      "blue2": 43.7,
      "red2": 45.9,
      "red3": 46.4,
      "blue3": 43.7
    }
  },
  "godEater": {
    "rank": 64,
    "meanWr": 45.1,
    "spread": 3.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 44.6,
      "blue1": 44.2,
      "blue2": 43.8,
      "red2": 46.2,
      "red3": 47.6,
      "blue3": 44.0
    }
  },
  "brave": {
    "rank": 65,
    "meanWr": 45.1,
    "spread": 3.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 46.3,
      "blue1": 43.4,
      "blue2": 44.1,
      "red2": 45.5,
      "red3": 47.2,
      "blue3": 44.0
    }
  },
  "adjudicator": {
    "rank": 66,
    "meanWr": 44.5,
    "spread": 6.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 46.3,
      "blue1": 41.7,
      "blue2": 41.6,
      "red2": 45.7,
      "red3": 47.7,
      "blue3": 44.1
    }
  },
  "magicArcher": {
    "rank": 67,
    "meanWr": 44.3,
    "spread": 3.4,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 44.9,
      "blue1": 43.3,
      "blue2": 42.6,
      "red2": 46.0,
      "red3": 45.5,
      "blue3": 43.3
    }
  },
  "primalArcher": {
    "rank": 68,
    "meanWr": 44.1,
    "spread": 4.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.7,
      "blue1": 43.4,
      "blue2": 41.7,
      "red2": 45.0,
      "red3": 45.8,
      "blue3": 43.1
    }
  },
  "priest": {
    "rank": 69,
    "meanWr": 43.3,
    "spread": 3.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 44.9,
      "blue1": 43.3,
      "blue2": 41.5,
      "red2": 43.0,
      "red3": 45.2,
      "blue3": 42.2
    }
  },
  "butterflyDancer": {
    "rank": 70,
    "meanWr": 43.3,
    "spread": 4.8,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 43.1,
      "blue1": 41.9,
      "blue2": 42.7,
      "red2": 44.4,
      "red3": 46.2,
      "blue3": 41.4
    }
  }
},
  },
  "V3.6-G08-72h": {
    meta: {
      baseLabel: "V3.6-G08-72h",
      source: "V_draft v3 · 72 将 CM 六席边际胜率",
      games: 125600,
      heroCount: 72,
    },
    heroes: {
  "swordChild": {
    "rank": 1,
    "meanWr": 62.9,
    "spread": 5.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 60.0,
      "blue1": 63.2,
      "blue2": 61.8,
      "red2": 62.4,
      "red3": 65.8,
      "blue3": 64.0
    }
  },
  "azureFlameWitch": {
    "rank": 2,
    "meanWr": 59.9,
    "spread": 16.1,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 51.6,
      "blue1": 67.4,
      "blue2": 65.9,
      "red2": 52.0,
      "red3": 54.8,
      "blue3": 67.7
    }
  },
  "adventurer": {
    "rank": 3,
    "meanWr": 59.4,
    "spread": 3.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 59.3,
      "blue1": 58.1,
      "blue2": 58.3,
      "red2": 59.2,
      "red3": 61.8,
      "blue3": 59.9
    }
  },
  "spiritTide": {
    "rank": 4,
    "meanWr": 58.9,
    "spread": 11.7,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 53.0,
      "blue1": 61.9,
      "blue2": 61.6,
      "red2": 53.9,
      "red3": 58.3,
      "blue3": 64.6
    }
  },
  "gluttonousGirl": {
    "rank": 5,
    "meanWr": 58.3,
    "spread": 3.1,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 56.5,
      "blue1": 58.6,
      "blue2": 57.9,
      "red2": 58.7,
      "red3": 58.7,
      "blue3": 59.6
    }
  },
  "sealer": {
    "rank": 6,
    "meanWr": 57.3,
    "spread": 2.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 57.1,
      "blue1": 57.3,
      "blue2": 56.8,
      "red2": 56.9,
      "red3": 58.9,
      "blue3": 56.7
    }
  },
  "trickAdventurer": {
    "rank": 7,
    "meanWr": 57.1,
    "spread": 5.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 58.4,
      "blue1": 54.6,
      "blue2": 56.6,
      "red2": 55.6,
      "red3": 59.7,
      "blue3": 57.5
    }
  },
  "barrierMaster": {
    "rank": 8,
    "meanWr": 56.0,
    "spread": 2.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 56.7,
      "blue1": 55.2,
      "blue2": 55.8,
      "red2": 55.3,
      "red3": 57.4,
      "blue3": 55.7
    }
  },
  "missionary": {
    "rank": 9,
    "meanWr": 55.6,
    "spread": 6.7,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 58.5,
      "blue1": 55.2,
      "blue2": 51.8,
      "red2": 57.4,
      "red3": 56.7,
      "blue3": 54.2
    }
  },
  "slothGirl": {
    "rank": 10,
    "meanWr": 55.6,
    "spread": 3.0,
    "bestSeat": "蓝3(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 55.4,
      "blue1": 55.3,
      "blue2": 54.3,
      "red2": 56.5,
      "red3": 54.9,
      "blue3": 57.3
    }
  },
  "marksman": {
    "rank": 11,
    "meanWr": 55.5,
    "spread": 2.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 56.1,
      "blue1": 55.1,
      "blue2": 54.3,
      "red2": 55.0,
      "red3": 56.8,
      "blue3": 55.5
    }
  },
  "magicalGirl": {
    "rank": 12,
    "meanWr": 55.3,
    "spread": 2.3,
    "bestSeat": "蓝3(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 55.7,
      "blue1": 54.8,
      "blue2": 54.3,
      "red2": 54.8,
      "red3": 55.6,
      "blue3": 56.7
    }
  },
  "greedyGirl": {
    "rank": 13,
    "meanWr": 54.6,
    "spread": 2.6,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 55.8,
      "blue1": 54.4,
      "blue2": 53.2,
      "red2": 55.4,
      "red3": 53.8,
      "blue3": 55.2
    }
  },
  "defiler": {
    "rank": 14,
    "meanWr": 54.5,
    "spread": 2.8,
    "bestSeat": "蓝2(连尾)",
    "worstSeat": "红2(连首)",
    "seats": {
      "red1": 53.9,
      "blue1": 54.4,
      "blue2": 55.9,
      "red2": 53.1,
      "red3": 55.0,
      "blue3": 54.6
    }
  },
  "swordWitch": {
    "rank": 15,
    "meanWr": 54.0,
    "spread": 2.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 53.6,
      "blue1": 54.6,
      "blue2": 53.2,
      "red2": 53.8,
      "red3": 55.3,
      "blue3": 53.6
    }
  },
  "heretic": {
    "rank": 16,
    "meanWr": 53.6,
    "spread": 2.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 53.9,
      "blue1": 53.1,
      "blue2": 53.7,
      "red2": 54.1,
      "red3": 54.6,
      "blue3": 51.9
    }
  },
  "fighter": {
    "rank": 17,
    "meanWr": 53.3,
    "spread": 4.8,
    "bestSeat": "蓝2(连尾)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 50.4,
      "blue1": 55.0,
      "blue2": 55.2,
      "red2": 52.3,
      "red3": 52.4,
      "blue3": 54.6
    }
  },
  "witchHunter": {
    "rank": 18,
    "meanWr": 53.3,
    "spread": 4.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 53.4,
      "blue1": 52.1,
      "blue2": 51.4,
      "red2": 55.7,
      "red3": 54.7,
      "blue3": 52.1
    }
  },
  "elementalist": {
    "rank": 19,
    "meanWr": 53.0,
    "spread": 3.2,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红3(连尾)",
    "seats": {
      "red1": 53.5,
      "blue1": 53.5,
      "blue2": 52.3,
      "red2": 51.9,
      "red3": 51.9,
      "blue3": 55.0
    }
  },
  "yinYangMaster": {
    "rank": 20,
    "meanWr": 52.4,
    "spread": 3.0,
    "bestSeat": "蓝3(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 53.7,
      "blue1": 51.1,
      "blue2": 52.2,
      "red2": 51.3,
      "red3": 52.1,
      "blue3": 54.1
    }
  },
  "elderPriest": {
    "rank": 21,
    "meanWr": 52.2,
    "spread": 2.6,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 52.9,
      "blue1": 52.5,
      "blue2": 52.2,
      "red2": 52.5,
      "red3": 52.7,
      "blue3": 50.3
    }
  },
  "windSwordmaster": {
    "rank": 22,
    "meanWr": 52.1,
    "spread": 3.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 52.9,
      "blue1": 51.0,
      "blue2": 50.9,
      "red2": 52.1,
      "red3": 54.0,
      "blue3": 51.7
    }
  },
  "assassin": {
    "rank": 23,
    "meanWr": 52.0,
    "spread": 3.5,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 54.1,
      "blue1": 51.8,
      "blue2": 50.6,
      "red2": 52.2,
      "red3": 51.6,
      "blue3": 51.9
    }
  },
  "holyLancer": {
    "rank": 24,
    "meanWr": 51.6,
    "spread": 6.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 53.6,
      "blue1": 48.3,
      "blue2": 50.2,
      "red2": 52.9,
      "red3": 55.0,
      "blue3": 49.5
    }
  },
  "holyAdjudicator": {
    "rank": 25,
    "meanWr": 51.3,
    "spread": 2.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 50.7,
      "blue1": 50.7,
      "blue2": 50.5,
      "red2": 52.1,
      "red3": 52.8,
      "blue3": 51.3
    }
  },
  "beastWarrior": {
    "rank": 26,
    "meanWr": 51.2,
    "spread": 2.5,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 51.6,
      "blue1": 49.9,
      "blue2": 50.4,
      "red2": 51.7,
      "red3": 52.5,
      "blue3": 50.8
    }
  },
  "apprenticeProducer": {
    "rank": 27,
    "meanWr": 50.8,
    "spread": 3.0,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 49.9,
      "blue1": 51.3,
      "blue2": 50.4,
      "red2": 50.2,
      "red3": 50.0,
      "blue3": 53.0
    }
  },
  "plagueMage": {
    "rank": 28,
    "meanWr": 50.7,
    "spread": 1.2,
    "bestSeat": "蓝1(连首)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 50.0,
      "blue1": 51.2,
      "blue2": 50.1,
      "red2": 50.9,
      "red3": 50.9,
      "blue3": 50.8
    }
  },
  "sage": {
    "rank": 29,
    "meanWr": 50.5,
    "spread": 4.5,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红3(连尾)",
    "seats": {
      "red1": 49.2,
      "blue1": 50.6,
      "blue2": 51.5,
      "red2": 49.5,
      "red3": 48.9,
      "blue3": 53.4
    }
  },
  "bloodSwordSpirit": {
    "rank": 30,
    "meanWr": 50.4,
    "spread": 2.5,
    "bestSeat": "蓝1(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 50.0,
      "blue1": 51.6,
      "blue2": 49.2,
      "red2": 50.8,
      "red3": 51.4,
      "blue3": 49.1
    }
  },
  "ranger": {
    "rank": 31,
    "meanWr": 50.4,
    "spread": 2.9,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 50.8,
      "blue1": 50.8,
      "blue2": 48.8,
      "red2": 51.8,
      "red3": 49.9,
      "blue3": 50.0
    }
  },
  "delinquentGirl": {
    "rank": 32,
    "meanWr": 50.1,
    "spread": 2.2,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红2(连首)",
    "seats": {
      "red1": 49.3,
      "blue1": 49.5,
      "blue2": 50.9,
      "red2": 49.0,
      "red3": 51.1,
      "blue3": 51.2
    }
  },
  "berserker": {
    "rank": 33,
    "meanWr": 50.0,
    "spread": 1.9,
    "bestSeat": "蓝1(连首)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 49.3,
      "blue1": 51.1,
      "blue2": 50.4,
      "red2": 49.6,
      "red3": 49.4,
      "blue3": 50.2
    }
  },
  "cardinal": {
    "rank": 34,
    "meanWr": 49.8,
    "spread": 1.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "红1(独)",
    "seats": {
      "red1": 49.1,
      "blue1": 50.2,
      "blue2": 50.0,
      "red2": 49.5,
      "red3": 50.3,
      "blue3": 49.8
    }
  },
  "enviousGirl": {
    "rank": 35,
    "meanWr": 49.8,
    "spread": 3.7,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 51.5,
      "blue1": 49.4,
      "blue2": 47.8,
      "red2": 50.4,
      "red3": 49.6,
      "blue3": 50.1
    }
  },
  "mischiefGirl": {
    "rank": 36,
    "meanWr": 49.3,
    "spread": 2.5,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.6,
      "blue1": 48.2,
      "blue2": 49.0,
      "red2": 50.0,
      "red3": 49.7,
      "blue3": 48.5
    }
  },
  "heroicPuppet": {
    "rank": 37,
    "meanWr": 49.3,
    "spread": 4.4,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.0,
      "blue1": 47.4,
      "blue2": 47.7,
      "red2": 48.9,
      "red3": 51.8,
      "blue3": 50.0
    }
  },
  "orchestraLeader": {
    "rank": 38,
    "meanWr": 49.1,
    "spread": 2.2,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 49.7,
      "blue1": 47.5,
      "blue2": 49.2,
      "red2": 49.6,
      "red3": 49.5,
      "blue3": 48.9
    }
  },
  "magicSwordsman": {
    "rank": 39,
    "meanWr": 48.8,
    "spread": 2.0,
    "bestSeat": "蓝2(连尾)",
    "worstSeat": "红3(连尾)",
    "seats": {
      "red1": 48.4,
      "blue1": 49.2,
      "blue2": 50.0,
      "red2": 48.7,
      "red3": 47.9,
      "blue3": 48.6
    }
  },
  "soulWarlock": {
    "rank": 40,
    "meanWr": 48.6,
    "spread": 3.4,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.9,
      "blue1": 48.8,
      "blue2": 47.1,
      "red2": 50.5,
      "red3": 49.0,
      "blue3": 48.1
    }
  },
  "saint": {
    "rank": 41,
    "meanWr": 48.5,
    "spread": 3.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 47.8,
      "blue1": 48.9,
      "blue2": 47.2,
      "red2": 49.8,
      "red3": 50.4,
      "blue3": 47.1
    }
  },
  "guardianAngel": {
    "rank": 42,
    "meanWr": 48.5,
    "spread": 5.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.7,
      "blue1": 47.2,
      "blue2": 45.2,
      "red2": 50.1,
      "red3": 50.9,
      "blue3": 47.5
    }
  },
  "inquisitor": {
    "rank": 43,
    "meanWr": 48.5,
    "spread": 6.6,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.3,
      "blue1": 45.4,
      "blue2": 46.1,
      "red2": 52.0,
      "red3": 50.9,
      "blue3": 45.9
    }
  },
  "holidayMage": {
    "rank": 44,
    "meanWr": 48.3,
    "spread": 4.7,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 50.2,
      "blue1": 45.6,
      "blue2": 47.3,
      "red2": 50.1,
      "red3": 49.1,
      "blue3": 47.2
    }
  },
  "trickHolyArcher": {
    "rank": 45,
    "meanWr": 48.1,
    "spread": 4.0,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 49.6,
      "blue1": 47.3,
      "blue2": 45.5,
      "red2": 49.2,
      "red3": 49.3,
      "blue3": 47.6
    }
  },
  "magicLancer": {
    "rank": 46,
    "meanWr": 48.0,
    "spread": 9.8,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 47.6,
      "blue1": 47.0,
      "blue2": 43.5,
      "red2": 53.3,
      "red3": 52.8,
      "blue3": 43.5
    }
  },
  "mystic": {
    "rank": 47,
    "meanWr": 47.9,
    "spread": 6.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.6,
      "blue1": 45.5,
      "blue2": 46.9,
      "red2": 48.2,
      "red3": 51.7,
      "blue3": 46.8
    }
  },
  "templar": {
    "rank": 48,
    "meanWr": 47.9,
    "spread": 3.2,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 48.2,
      "blue1": 47.2,
      "blue2": 46.9,
      "red2": 49.1,
      "red3": 49.5,
      "blue3": 46.3
    }
  },
  "headMaid": {
    "rank": 49,
    "meanWr": 47.7,
    "spread": 3.1,
    "bestSeat": "红1(独)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 49.7,
      "blue1": 46.6,
      "blue2": 46.8,
      "red2": 47.8,
      "red3": 48.4,
      "blue3": 47.1
    }
  },
  "nobleLady": {
    "rank": 50,
    "meanWr": 47.6,
    "spread": 3.4,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 48.0,
      "blue1": 47.6,
      "blue2": 46.0,
      "red2": 49.3,
      "red3": 48.7,
      "blue3": 46.0
    }
  },
  "battleMage": {
    "rank": 51,
    "meanWr": 47.5,
    "spread": 2.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 47.8,
      "blue1": 46.5,
      "blue2": 47.4,
      "red2": 48.1,
      "red3": 49.0,
      "blue3": 46.3
    }
  },
  "redLotusKnight": {
    "rank": 52,
    "meanWr": 47.4,
    "spread": 5.4,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.6,
      "blue1": 45.8,
      "blue2": 44.6,
      "red2": 50.0,
      "red3": 48.7,
      "blue3": 47.6
    }
  },
  "talismanMaster": {
    "rank": 53,
    "meanWr": 47.3,
    "spread": 2.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.1,
      "blue1": 46.2,
      "blue2": 46.7,
      "red2": 47.4,
      "red3": 48.2,
      "blue3": 47.4
    }
  },
  "curseTalisman": {
    "rank": 54,
    "meanWr": 47.2,
    "spread": 3.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 48.2,
      "blue1": 45.7,
      "blue2": 46.2,
      "red2": 47.0,
      "red3": 48.9,
      "blue3": 47.1
    }
  },
  "bloodWitch": {
    "rank": 55,
    "meanWr": 47.1,
    "spread": 3.1,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红2(连首)",
    "seats": {
      "red1": 46.0,
      "blue1": 46.9,
      "blue2": 47.7,
      "red2": 45.5,
      "red3": 47.8,
      "blue3": 48.6
    }
  },
  "valkyrie": {
    "rank": 56,
    "meanWr": 47.0,
    "spread": 2.9,
    "bestSeat": "红1(独)",
    "worstSeat": "红2(连首)",
    "seats": {
      "red1": 48.9,
      "blue1": 46.2,
      "blue2": 46.8,
      "red2": 46.0,
      "red3": 47.1,
      "blue3": 47.2
    }
  },
  "sinBishop": {
    "rank": 57,
    "meanWr": 46.9,
    "spread": 3.5,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 47.8,
      "blue1": 46.7,
      "blue2": 45.1,
      "red2": 48.6,
      "red3": 47.3,
      "blue3": 45.8
    }
  },
  "swordEmperor": {
    "rank": 58,
    "meanWr": 46.7,
    "spread": 1.2,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 46.9,
      "blue1": 46.1,
      "blue2": 46.2,
      "red2": 47.3,
      "red3": 46.9,
      "blue3": 46.6
    }
  },
  "moonGoddess": {
    "rank": 59,
    "meanWr": 46.5,
    "spread": 5.9,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 48.1,
      "blue1": 44.9,
      "blue2": 43.7,
      "red2": 48.2,
      "red3": 49.6,
      "blue3": 44.6
    }
  },
  "adjudicator": {
    "rank": 60,
    "meanWr": 46.3,
    "spread": 3.0,
    "bestSeat": "蓝3(独)",
    "worstSeat": "红2(连首)",
    "seats": {
      "red1": 45.9,
      "blue1": 45.9,
      "blue2": 45.5,
      "red2": 45.3,
      "red3": 46.7,
      "blue3": 48.4
    }
  },
  "elfArcher": {
    "rank": 61,
    "meanWr": 46.1,
    "spread": 3.7,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 45.8,
      "blue1": 44.4,
      "blue2": 45.2,
      "red2": 48.1,
      "red3": 47.8,
      "blue3": 45.1
    }
  },
  "chronicler": {
    "rank": 62,
    "meanWr": 46.0,
    "spread": 3.3,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 46.9,
      "blue1": 44.1,
      "blue2": 46.7,
      "red2": 45.2,
      "red3": 47.4,
      "blue3": 45.6
    }
  },
  "prayer": {
    "rank": 63,
    "meanWr": 45.9,
    "spread": 4.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 45.8,
      "blue1": 44.3,
      "blue2": 45.5,
      "red2": 45.6,
      "red3": 48.4,
      "blue3": 45.9
    }
  },
  "magicArcher": {
    "rank": 64,
    "meanWr": 45.8,
    "spread": 3.1,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.5,
      "blue1": 45.4,
      "blue2": 44.4,
      "red2": 47.5,
      "red3": 46.7,
      "blue3": 45.3
    }
  },
  "holyArcher": {
    "rank": 65,
    "meanWr": 45.7,
    "spread": 4.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.5,
      "blue1": 45.4,
      "blue2": 43.4,
      "red2": 47.2,
      "red3": 47.6,
      "blue3": 45.0
    }
  },
  "bard": {
    "rank": 66,
    "meanWr": 45.6,
    "spread": 3.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.7,
      "blue1": 44.7,
      "blue2": 43.7,
      "red2": 46.4,
      "red3": 47.4,
      "blue3": 45.5
    }
  },
  "godEater": {
    "rank": 67,
    "meanWr": 45.5,
    "spread": 4.6,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 44.8,
      "blue1": 44.5,
      "blue2": 43.2,
      "red2": 47.7,
      "red3": 47.8,
      "blue3": 45.1
    }
  },
  "starfallWitch": {
    "rank": 68,
    "meanWr": 45.1,
    "spread": 3.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 44.6,
      "blue1": 45.2,
      "blue2": 44.8,
      "red2": 46.8,
      "red3": 45.9,
      "blue3": 43.5
    }
  },
  "primalArcher": {
    "rank": 69,
    "meanWr": 44.7,
    "spread": 4.3,
    "bestSeat": "红2(连首)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 45.4,
      "blue1": 43.7,
      "blue2": 42.7,
      "red2": 47.0,
      "red3": 46.5,
      "blue3": 43.1
    }
  },
  "brave": {
    "rank": 70,
    "meanWr": 44.7,
    "spread": 2.0,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝1(连首)",
    "seats": {
      "red1": 44.2,
      "blue1": 43.6,
      "blue2": 44.5,
      "red2": 45.6,
      "red3": 45.6,
      "blue3": 44.6
    }
  },
  "butterflyDancer": {
    "rank": 71,
    "meanWr": 44.1,
    "spread": 5.1,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝3(独)",
    "seats": {
      "red1": 42.5,
      "blue1": 43.2,
      "blue2": 44.4,
      "red2": 45.7,
      "red3": 47.0,
      "blue3": 41.9
    }
  },
  "priest": {
    "rank": 72,
    "meanWr": 42.5,
    "spread": 5.7,
    "bestSeat": "红3(连尾)",
    "worstSeat": "蓝2(连尾)",
    "seats": {
      "red1": 44.7,
      "blue1": 41.4,
      "blue2": 39.2,
      "red2": 43.2,
      "red3": 44.9,
      "blue3": 41.3
    }
  }
},
  },
};

export function getCurrentAiStatsContext() {
  const meta = typeof window !== "undefined" ? window.XINGBEI_MODEL_META : null;
  const baseLabel = meta?.baseLabel ?? null;
  const modelLabel = meta?.label ?? null;
  if (baseLabel && AI_HERO_STATS_BY_MODEL[baseLabel]) {
    return {
      modelLabel: modelLabel || baseLabel,
      baseLabel,
      isLiveModel: true,
      dataset: AI_HERO_STATS_BY_MODEL[baseLabel],
    };
  }
  const fallback = AI_HERO_STATS_BY_MODEL["V3.6-G08-72h"] ?? AI_HERO_STATS_BY_MODEL["V3.6-G07"];
  return {
    modelLabel: modelLabel || "本地规则 AI（参考 V3.6-G07）",
    baseLabel: baseLabel || "V3.6-G07",
    isLiveModel: false,
    dataset: fallback,
  };
}

export function getHeroAiStat(heroId) {
  const ctx = getCurrentAiStatsContext();
  return ctx.dataset?.heroes?.[heroId] ?? null;
}
