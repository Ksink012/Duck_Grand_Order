const icons = new Map<string, string>()
function register(names: string, ext: string) {
  for (const name of names.split(' ')) {
    icons.set(name.toLowerCase(), '/assets/class/Class-' + name + '-Gold.' + ext)
  }
}
register('All Alterego Archer Assassin Avenger Beast Berserker BrokenArcher Caster Extra Extra-I Extra-II Foreigner Lancer MoonCancer Pretender Rider Ruler Saber Shielder Unknown', 'webp')
register('Another BrokenRole Chaos DragonExile Eclipse GateKeeper Gunner Launcher Lostman Missflower Monster Mooncell Nonclass PlayerFaker Polyhedron Strayer', 'png')

export function classIconUrl(cls?: string | null): string {
  return icons.get(cls?.trim().toLowerCase() ?? '') ?? icons.get('unknown')!
}

const colors = new Map(Object.entries({
  r: 0xd6453a, g: 0x45a06f, b: 0x4b89c8, gold: 0xc6a04b, white: 0xefe8dc,
  black: 0x5c5260, rainbow: 0xd9b45a, none: 0xd8d0c2, spirit: 0x4fe6cd,
}))

export function colorHex(color?: string | null): number {
  return colors.get(color ?? 'none') ?? colors.get('none')!
}
