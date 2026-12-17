// Word lists by difficulty. Harder words are worth more points.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BlindDrawWords = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  return {
    easy: [
      'apple', 'banana', 'pizza', 'cake', 'cookie', 'egg', 'carrot', 'cheese', 'cherry', 'lollipop',
      'cat', 'dog', 'fish', 'bird', 'snake', 'bee', 'snail', 'frog', 'duck', 'pig',
      'cow', 'mouse', 'house', 'tent', 'car', 'bus', 'boat', 'train', 'sun', 'moon',
      'star', 'cloud', 'rainbow', 'tree', 'flower', 'leaf', 'mushroom', 'phone', 'clock', 'key',
      'hat', 'shoe', 'sock', 'ball', 'kite', 'balloon', 'book', 'pencil', 'gift', 'candle',
      'heart', 'eye', 'nose', 'hand', 'smile', 'door', 'chair', 'bed', 'cup', 'spoon',
      'umbrella', 'glasses', 'crown', 'bell', 'ghost', 'robot', 'snowman', 'fork', 'lamp', 'shirt'
    ],
    medium: [
      'hot dog', 'ice cream', 'donut', 'taco', 'popcorn', 'sandwich', 'pancake', 'watermelon', 'pineapple', 'burger',
      'spider', 'butterfly', 'turtle', 'octopus', 'shark', 'whale', 'giraffe', 'elephant', 'penguin', 'owl',
      'crab', 'dinosaur', 'castle', 'bridge', 'lighthouse', 'igloo', 'pyramid', 'bicycle', 'airplane', 'rocket',
      'helicopter', 'submarine', 'tractor', 'lightning', 'volcano', 'island', 'cactus', 'palm tree', 'pumpkin', 'campfire',
      'waterfall', 'laptop', 'television', 'camera', 'headphones', 'scissors', 'hammer', 'ladder', 'guitar', 'drum',
      'piano', 'trumpet', 'skateboard', 'trophy', 'backpack', 'anchor', 'sword', 'unicorn', 'mermaid', 'pirate',
      'wizard', 'astronaut', 'toothbrush', 'toilet', 'bathtub', 'fridge', 'teapot', 'tornado', 'treasure', 'magnet',
      'light bulb', 'skeleton', 'mustache', 'traffic light', 'stop sign', 'mailbox', 'swing', 'ferris wheel', 'sandcastle', 'dragon'
    ],
    hard: [
      'haunted house', 'traffic jam', 'solar eclipse', 'brain freeze', 'sleepwalking', 'time machine', 'black hole', 'food fight', 'birthday party', 'alarm clock',
      'jellyfish', 'lawn mower', 'vending machine', 'escalator', 'parachute', 'quicksand', 'sunburn', 'hiccups', 'earthquake', 'sneezing',
      'juggling', 'tightrope', 'bubble bath', 'snowball fight', 'magic trick', 'pillow fort', 'treehouse', 'waterslide', 'hide and seek', 'fireworks',
      'scarecrow', 'werewolf', 'broken heart', 'gravity', 'homework', 'nightmare', 'shadow', 'reflection', 'wifi', 'recycling',
      'selfie', 'photobomb', 'jet lag', 'road trip', 'garage sale', 'stage fright', 'dance battle', 'pirate ship', 'bank robbery', 'alien abduction',
      'zombie apocalypse', 'sea monster', 'ice skating', 'scuba diver', 'rocket launch', 'tug of war', 'pinball', 'roller coaster', 'hot air balloon', 'conveyor belt'
    ]
  };
});
