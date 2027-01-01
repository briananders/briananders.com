/** Which way an ant faces: up, right, down or left. Turning right adds one. */
type Heading = 0 | 1 | 2 | 3;

export interface Ant {
  x: number;
  y: number;
  heading: Heading;
}

const MIN_COLORS = 2;
const MAX_COLORS = 12;
const HEADING_COUNT = 4;

/** Horizontal and vertical movement for each heading. y grows downward, as on a canvas. */
const MOVES = [[0, -1], [1, 0], [0, 1], [-1, 0]];

/** Drops every character a rule can't contain, leaving only L and R in either case. */
function keepTurns(text: string): string {
  return text.replace(/[^LR]/gi, '');
}

/**
 * Reads a rule such as `RL` typed by a visitor.
 *
 * @param {string} text - One L or R per color.
 * @returns {string | null} The rule in capitals, or null when it isn't a valid rule.
 */
function parseRule(text: string): string | null {
  const rule = text.trim().toUpperCase();
  if (rule.length < MIN_COLORS || rule.length > MAX_COLORS || !/^[LR]+$/.test(rule)) {
    return null;
  }
  return rule;
}

/**
 * Langton's ant on a square board whose edges wrap around.
 *
 * Each letter of the rule belongs to one color: an ant on color N makes turn N,
 * changes the square to the next color, then moves forward one square. The
 * classic ant is `RL`.
 *
 * @class Simulation
 */
class Simulation {
  readonly size: number;

  readonly rule: string;

  readonly ants: Ant[] = [];

  steps = 0;

  #colors: Uint8Array;

  /**
   * Creates a blank board with no ants.
   *
   * @param {number} size - Squares along each side.
   * @param {string} rule - A rule accepted by `parseRule`.
   */
  constructor(size: number, rule: string) {
    this.size = size;
    this.rule = rule;
    this.#colors = new Uint8Array(size * size);
  }

  /** Wraps a coordinate that is off the board by at most one board length. */
  #wrap(coordinate: number): number {
    return (coordinate + this.size) % this.size;
  }

  /**
   * Returns the color number of a square. Coordinates past an edge wrap around.
   * An arrow function, so it can be passed around on its own.
   */
  colorAt = (x: number, y: number): number => this.#colors[this.#wrap(y) * this.size + this.#wrap(x)];

  /** Places an ant facing up. */
  addAnt(x: number, y: number): void {
    this.ants.push({ x, y, heading: 0 });
  }

  /** Turns one ant, recolors its square and moves it forward. */
  #moveAnt(ant: Ant): void {
    const square = ant.y * this.size + ant.x;
    const color = this.#colors[square];
    // A left turn is three right turns, which keeps the heading positive.
    let quarterTurns = 1;
    if (this.rule[color] === 'L') quarterTurns = 3;

    this.#colors[square] = (color + 1) % this.rule.length;
    ant.heading = (ant.heading + quarterTurns) % HEADING_COUNT as Heading;
    const [moveX, moveY] = MOVES[ant.heading];
    ant.x = this.#wrap(ant.x + moveX);
    ant.y = this.#wrap(ant.y + moveY);
  }

  /** Moves every ant once, in the order they were added. */
  step(): void {
    this.ants.forEach((ant) => this.#moveAnt(ant));
    this.steps++;
  }
}

export type { Simulation };
module.exports = { Simulation, keepTurns, parseRule, MAX_COLORS };
