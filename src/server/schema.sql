create extension if not exists btree_gist;

create table if not exists courts (
  id   int primary key,
  name text not null unique
);

create table if not exists bookings (
  id            int generated always as identity primary key,
  code          text not null unique,
  court_id      int not null references courts(id),
  play_date     date not null,
  start_hour    int not null,
  end_hour      int not null,
  customer_name text not null,
  phone         text not null,
  total         int not null check (total >= 0),
  status        text not null default 'booked' check (status in ('booked', 'paid', 'cancelled')),
  created_at    timestamptz not null default now(),
  check (start_hour >= 0 and end_hour <= 24 and start_hour < end_hour),
  -- Bentrok jadwal ditolak database, bukan pengecekan aplikasi yang bisa kalah balapan.
  constraint bookings_no_overlap exclude using gist (
    court_id with =, play_date with =, int4range(start_hour, end_hour) with &&
  ) where (status <> 'cancelled')
);

create table if not exists products (
  id    int primary key,
  name  text not null unique,
  price int not null check (price >= 0),
  stock int not null check (stock >= 0)
);

create table if not exists sales (
  id         int generated always as identity primary key,
  request_id uuid not null unique,
  booking_id int references bookings(id),
  method     text not null check (method in ('cash', 'qris')),
  total      int not null check (total >= 0),
  received   int not null,
  sold_on    date not null,
  created_at timestamptz not null default now(),
  check (received >= total)
);

create table if not exists sale_items (
  sale_id    int not null references sales(id),
  product_id int not null references products(id),
  quantity   int not null check (quantity > 0),
  unit_price int not null,
  primary key (sale_id, product_id)
);

create table if not exists staff (
  id            int generated always as identity primary key,
  username      text not null unique,
  password_hash text not null
);

create table if not exists sessions (
  token_hash text primary key,
  staff_id   int not null references staff(id) on delete cascade,
  expires_at timestamptz not null
);
