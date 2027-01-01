// Original adult anime hosts and alternate takes. Direction tags are recording notes only.
(() => {
  const cast=window.drawsomeCast;
  const cues='intro lobby draw last describe choose reveal scores final ten five resume caption pass chains team won missed classic speed line blind double inside telephone endless coop'.split(' ');
  function pack(name,lines,adult=false){
    if(lines.length!==cues.length) throw Error(name);
    return {name,adult,lines:Object.fromEntries(cues.map((k,i)=>[k,lines[i]]))};
  }
  cast.hikari=pack('Hikari · Anime ace',[
    '[excited] Hikari here! My final form? A stick figure.', 'Party assembled! Phones up!', 'Pens out! Make it legendary!', 'Double points! This is our comeback arc!', 'Quick! Write a fake title!', 'Which title is real? Vote!', '[gasps] The plot twist!', 'Who leveled up?', 'Our champions! Roll credits!', 'Ten seconds!', 'Five! Go go go!', 'And we’re back!', 'Caption that picture!', 'Draw the new caption!', 'Let’s see the whole saga!', 'Team score check!', 'Victory! We did it!', 'So close! Training arc?', 'Draw your prompt. Bluff on theirs. Vote for the truth!', 'Speed Draw! Draw, bluff, vote. Beat the clock!', 'One Line! Finish before you lift your finger!', 'Blind Artist! Your ink fades, but it’s saved.', 'Two ideas, one drawing. Fusion!', 'Inside Jokes! Draw your party’s prompts!', 'Draw, then caption. Pass it on instead of voting!', 'Keep playing until the host ends it at standings.', 'Team up! Guess right to beat the target!'
  ]);
  cast.yoru=pack('Yoru · Midnight anime (18+)',[
    '[whispers] I’m Yoru. Oh, you wanted a drawing lesson?', 'Back for another round, darling?', '[playfully] Draw it. Nice and slow.', 'Double points. Make me blush.', 'Tell me a convincing lie.', 'Which one is real? Choose.', '[laughs softly] Look who fell for it.', 'Who’s on top tonight?', 'Our winner. Come take a bow.', 'Ten seconds, darling.', 'Five. Don’t stop.', 'Where were we?', 'Caption this for me.', 'Draw what they wrote.', 'Let’s see what you started.', 'Our score, together.', 'We make a lovely team.', 'Almost. One more try?', 'Draw your secret. Write a bluff. Vote for the truth.', 'Quick strokes, quick lies, quick votes.', 'One stroke. Don’t lift that finger.', 'Your ink fades. I’ll remember every line.', 'Two prompts. Bring them together in one picture.', 'Draw the secrets your friends sent in.', 'Draw, caption, pass it on. No votes tonight.', 'Another round until the host says stop at standings.', 'Play together. Correct guesses fill the team score.'
  ],true);
  const keys='draw draw describe describe describe choose choose choose reveal reveal reveal ten five scores'.split(' ');
  const takes={
    reggie:['Sketch away, please.','Pencils up. No tracing.','A plausible fib, please.','Name this alleged art.','Invent a title. Be subtle.','Vote for the original.','Which is genuine?','Choose wisely. Or don’t.','[sighs] Oh, good heavens.','The verdict is in.','Who bought that forgery?','Ten seconds, please.','Five. Chop chop.','Let’s inspect the damage.'],
    velvet:['Make a little art.','Show me your lines.','A little white lie?','Give it a tempting title.','Write me a bluff.','Trust your gut. Vote.','Which one feels true?','Make your pick.','[chuckles] Caught you.','Let’s peek at the votes.','And the real title is...','Ten to go.','Five left!','Who’s ahead?'],
    'velvet-night':['Draw it for me. Slowly.','[whispers] Use those hands.','Lie to me, gorgeous.','Make that title irresistible.','Give me a naughty little fib.','Pick the real one, honey.','Which one wants you back?','Vote. I can wait.','[laughs] You took the bait.','Time to undress that lie.','Let’s see who teased who.','Ten more seconds.','Five. Hold on.','Who came first?'],
    baz:['Draw! I’ll supervise.','Go! Do the arty bit!','Make up a name, mate.','Lie like it’s tax time!','Fake title. Real spelling.','Vote! Use both brain cells.','Pick the true one!','Which one’s not made up?','[laughs] No way, mate!','Right, who got mugged?','I knew it! What was it?','Ten ticks, mate!','Five! Crikey!','Who’s winning, then?'],
    dot:['Draw. Surprise me.','Start the damage.','Title this mess.','Write a credible lie.','Make something up.','Find the truth.','Vote. No pressure. Some.','Pick one. Please.','[sighs] Of course.','Well. That happened.','Let’s see who blinked.','Ten seconds. Still.','Five. Tick tock.','Numbers. Finally.'],
    grimjaw:['Draw your destiny!','Wield the pen!','Forge a false title!','Set your trap!','Write a lie worthy of war!','Vote, warriors!','Seek the true name!','Choose your champion!','[laughs] The trap springs!','Behold the fallen!','Truth cuts deep!','Ten seconds remain!','Five! Strike!','Count the spoils!'],
    poppy:['Draw for glory!','Let’s see those doodles!','Fake title time!','Name that masterpiece!','Bluff your hearts out!','Lock in your vote!','Spot the real title!','What’s your pick?','[excited] Who fooled who?','Show me the votes!','Oh, this is juicy!','Ten on the clock!','Five! Hustle!','Leaderboard time!'],
    hikari:['Draw! Power up!','Sketch attack!','Write a decoy title!','Bluff mode, activate!','Name that scene!','Find the real one!','Vote with your heart!','Pick the canon title!','[gasps] Betrayal!','Reveal the secret!','Who saw that coming?','Ten ticks!','Five! Faster!','Check your rank!'],
    yoru:['Show me those strokes.','Draw a little closer.','Whisper me a lie.','Make up a title, love.','Tempt me with a bluff.','Choose the honest one.','Trust your instincts. Vote.','Which one feels right?','[whispers] There it is.','Oh, you believed that?','Let’s see your secrets.','Ten. Take a breath.','Five, sweetheart.','Let’s check the score.']
  };
  window.voiceTakes={};
  for(const [id,lines] of Object.entries(takes)){
    const out=window.voiceTakes[id]={};
    if(lines.length!==keys.length)throw Error(id);
    lines.forEach((text,i)=>(out[keys[i]]??=[]).push(text));
  }
})();
