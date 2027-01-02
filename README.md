# SpaceMed

A health helper you talk to instead of type to. Two of us built it at HackMIT 2025, over one weekend in September.

[![The view from a spacecraft window: the Earth at sunrise, a heartbeat line crossing the sky, and a moon with a Listen button on it](pictures/app.jpg)](https://apparlim.github.io/hackmit2025/)

[Try it in your browser](https://apparlim.github.io/hackmit2025/). The online version knows five topics and has no AI behind it. The full one runs on your computer.

You press the moon and ask something like "I have a headache, what should I do?". It answers in a few short points and asks one question back. If things are bad, you lift the cover off the SOS switch and press it, and it texts someone for you. We made it for [Mentra smart glasses](#made-for-mentra-glasses), where you can't type.

## How it works

1. The browser records your voice and the server sends it to Deepgram, which turns it into text.
2. Five common topics, such as fever and dehydration, have a fixed answer in `public/topics.js`. They work without any AI.
3. Everything else goes to Claude, with instructions to keep it to a few points and to say "call 911" when it sounds urgent.
4. SOS goes through Twilio. There's also `sos_voice.py`, which listens for "help" on a laptop and sends the message without any button.

Reminders live in memory, so they're gone when the server stops.

The voice on the five fixed topics is a recording made with [Kokoro](https://github.com/hexgrad/kokoro), an open-source voice. Other answers use a voice from your browser. `tools/make_voice.py` makes the recordings again.

The Earth is a small WebGL shader in `public/scene.js`, with no 3D library. The orange line is an orbit that also draws a heartbeat, and it shakes with your voice while you talk. I redid this front end in December 2026. The one we showed at HackMIT is in the history.

## Run it

```bash
npm install
npm start        # http://localhost:3000
```

It starts without any keys. You can set reminders and type a question about one of the five fixed topics. For the rest, put these in a file called `.env`:

```bash
ANTHROPIC_API_KEY=
DEEPGRAM_API_KEY=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_FROM=
TWILIO_TO=
```

`TWILIO_TO` is the phone that gets the SOS text. To use another Claude model, add `ANTHROPIC_MODEL`.

To open it from glasses or a phone on the same Wi-Fi, run `HOST=0.0.0.0 npm start` and use the link it prints. Browsers only share the microphone with `localhost` or `https` pages, so talking from another device also needs https in front of it.

`npm test` needs no keys. It covers the answers, the reminders and the attacks below.

## Keeping strangers out

The version we built at the hackathon trusted everyone. A review in January 2027 found three ways in:

- Any website open in the same browser could press SOS, because the server never checked where a request came from.
- Anyone on the Wi-Fi could choose the phone number and the words, so your Twilio account would call whoever they liked.
- One badly formed question stopped the whole server.

What it does now:

- It listens on your own computer only, and refuses requests from other sites.
- On the network it asks for a code, new each time it starts.
- The SOS number comes from `.env` and the words from `src/sos.js`. Pressing twice sends one text.
- Questions are limited to 20 a minute, and what people ask is never written to the log.

The code travels over plain http, so someone watching the same Wi-Fi could still read it. Put https in front if that matters to you.

## Please don't use it for real health questions

- The AI calls itself Dr. Aid and only talks about health. It's still an AI, not a doctor.
- The answers haven't been checked by anyone with medical training.

`public/healthcare-demo.html` is a separate demo page for appointments. It isn't connected to the server.

## Made for Mentra glasses

![Mentra Live, black smart glasses with a small camera in the corner of the frame](pictures/mentra-live.jpg)

SpaceMed was built for Mentra's smart glasses. Mentra was one of the sponsors at HackMIT 2025. Once the glasses are connected, you ask out loud and hear the answer, with your hands free the whole time. This repo has the server and the web page. The code that connected them to the glasses isn't here.

## Credits

- Photo of the glasses: [MentraOS](https://github.com/Mentra-Community/MentraOS), Apache 2.0. I put it on a plain background.
- Earth and Moon maps: NASA images, from [three-globe](https://github.com/vasturiano/three-globe) and [globe.gl](https://github.com/vasturiano/globe.gl). The clouds are from globe.gl too.
- Voice: [Kokoro](https://github.com/hexgrad/kokoro), Apache 2.0.
- Fonts: Krona One and Atkinson Hyperlegible, both under the Open Font License.
