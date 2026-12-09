//! Deploys one Klyro account per passkey, at an address fixed by the passkey and relying party:
//! salt = poseidon(x.low, x.high, y.low, y.high, rp.low, rp.high), deployer = this factory, class =
//! the class it was built with. So the address is known (and can receive money) before the account
//! exists. Anyone may call `deploy` (Klyro's relayer does and pays); a new account starts with no
//! guardians, so deploying it for someone else gains nothing.
//!
//! `latest_class` is the newest account code Klyro publishes; accounts upgrade themselves to it,
//! owner-signed. It never changes the addresses of new accounts.

#[starknet::interface]
pub trait IKlyroFactory<T> {
    fn deploy(ref self: T, x: u256, y: u256, rp_id_hash: u256) -> starknet::ContractAddress;
    fn salt(self: @T, x: u256, y: u256, rp_id_hash: u256) -> felt252;
    fn account_class(self: @T) -> starknet::ClassHash;
    fn latest_class(self: @T) -> starknet::ClassHash;
    fn set_latest_class(ref self: T, class_hash: starknet::ClassHash);
    fn admin(self: @T) -> starknet::ContractAddress;
}

#[starknet::contract]
pub mod KlyroFactory {
    use core::poseidon::poseidon_hash_span;
    use starknet::storage::{StoragePointerReadAccess, StoragePointerWriteAccess};
    use starknet::syscalls::deploy_syscall;
    use starknet::{ClassHash, ContractAddress, SyscallResultTrait, get_caller_address};

    #[storage]
    struct Storage {
        account_class: ClassHash,
        latest_class: ClassHash,
        admin: ContractAddress,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    pub enum Event {
        Deployed: Deployed,
    }
    #[derive(Drop, starknet::Event)]
    pub struct Deployed {
        #[key]
        pub account: ContractAddress,
    }

    #[constructor]
    fn constructor(ref self: ContractState, account_class: ClassHash, admin: ContractAddress) {
        self.account_class.write(account_class);
        self.latest_class.write(account_class);
        self.admin.write(admin);
    }

    fn salt_of(x: u256, y: u256, rp: u256) -> felt252 {
        poseidon_hash_span(array![x.low.into(), x.high.into(), y.low.into(), y.high.into(), rp.low.into(), rp.high.into()].span())
    }

    #[abi(embed_v0)]
    impl KlyroFactoryImpl of super::IKlyroFactory<ContractState> {
        fn deploy(ref self: ContractState, x: u256, y: u256, rp_id_hash: u256) -> ContractAddress {
            let mut calldata = array![];
            Serde::serialize(@x, ref calldata);
            Serde::serialize(@y, ref calldata);
            Serde::serialize(@rp_id_hash, ref calldata);
            let (account, _) = deploy_syscall(self.account_class.read(), salt_of(x, y, rp_id_hash), calldata.span(), false).unwrap_syscall();
            self.emit(Deployed { account });
            account
        }
        fn salt(self: @ContractState, x: u256, y: u256, rp_id_hash: u256) -> felt252 {
            salt_of(x, y, rp_id_hash)
        }
        fn account_class(self: @ContractState) -> ClassHash {
            self.account_class.read()
        }
        fn latest_class(self: @ContractState) -> ClassHash {
            self.latest_class.read()
        }
        fn set_latest_class(ref self: ContractState, class_hash: ClassHash) {
            assert(get_caller_address() == self.admin.read(), 'klyro: only the admin');
            self.latest_class.write(class_hash);
        }
        fn admin(self: @ContractState) -> ContractAddress {
            self.admin.read()
        }
    }
}
