const ADJ = ["Swift", "Cosmic", "Lucky", "Sneaky", "Brave", "Jolly", "Mellow", "Zesty", "Witty", "Sunny", "Clever", "Cheeky"];
const ANI = ["Fox", "Owl", "Panda", "Otter", "Koala", "Gecko", "Falcon", "Lynx", "Heron", "Badger", "Moose", "Newt"];
const BAD_NAME = ["fuck", "shit", "nigg", "cunt", "bitch", "rape", "nazi", "hitler", "dick", "cock", "pussy", "slut", "whore", "fag"];

export function randomName(): string {
  return `${ADJ[Math.floor(Math.random() * ADJ.length)]} ${ANI[Math.floor(Math.random() * ANI.length)]}`;
}

export function looksBad(s: string): boolean {
  const low = s.toLowerCase().replace(/[^a-z]/g, "");
  return BAD_NAME.some((b) => low.includes(b));
}

export function cleanName(raw: unknown): string {
  const s = String(raw ?? "")
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} _.\-]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16);
  if (!s || looksBad(s)) return randomName();
  return s;
}
