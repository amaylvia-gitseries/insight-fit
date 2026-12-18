// tryon.mjs
import { readFile } from "node:fs/promises";
import { Clothsy } from "clothsy-ai";

const clothsy = new Clothsy(); // reads CLOTHSY_API_KEY

const photo = await clothsy.images.upload(await readFile("shopper.jpg"), {
  filename: "shopper.jpg",
  contentType: "image/jpeg",
});
console.log(photo.id);

const garment = await clothsy.images.upload(await readFile("garment.jpg"), {
  filename: "garment.jpg",
  contentType: "image/jpeg",
});

const tryon = await clothsy.tryons.run({
  person: { imageId: photo.id },
  garment: { imageId: garment.id },
  title: "InSight Fit test",
  consent: true,
});
console.log(tryon.resultUrl);
