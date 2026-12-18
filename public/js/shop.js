"use strict";

const $ = (id) => document.getElementById(id);

function card(item) {
  const li = document.createElement("li");
  li.className = "shop-card";
  const a = document.createElement("a");
  a.href = `/i/${encodeURIComponent(item.id)}`;
  const thumb = document.createElement("span");
  if (item.hasThumb) {
    thumb.className = "shop-thumb";
    const img = document.createElement("img");
    img.src = `/api/items/${encodeURIComponent(item.id)}/thumb`;
    img.alt = "";
    img.loading = "lazy";
    thumb.append(img);
  } else {
    thumb.className = "shop-thumb shop-thumb-empty";
    thumb.textContent = "No photo";
  }
  const name = document.createElement("span");
  name.className = "shop-name";
  name.textContent = item.item;
  a.append(thumb, name);
  if (item.price) {
    const price = document.createElement("span");
    price.className = "shop-price";
    price.textContent = item.price;
    a.append(price);
  }
  const go = document.createElement("span");
  go.className = "shop-go";
  go.textContent = "Try it on";
  a.append(go);
  li.append(a);
  return li;
}

async function loadShop() {
  $("shop-retry").hidden = true;
  $("shop-status").textContent = "Loading the shop...";
  try {
    const res = await fetch("/api/shop");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "The shop could not load. Please try again.");
    $("shop-list").replaceChildren(...data.items.map(card));
    $("shop-empty").hidden = data.items.length > 0;
    $("shop-status").textContent = data.items.length
      ? `${data.items.length} ${data.items.length === 1 ? "item" : "items"} listed. Open one to try it on.`
      : "";
  } catch (e) {
    $("shop-status").textContent = e.message;
    $("shop-retry").hidden = false;
  }
}

$("shop-retry").addEventListener("click", loadShop);
loadShop();
