//! A bare ERC-20-shaped token for tests only (no access control on mint). Never deploy it as money.
#[starknet::interface]
pub trait IMockToken<T> {
    fn mint(ref self: T, to: starknet::ContractAddress, amount: u256);
    fn transfer(ref self: T, recipient: starknet::ContractAddress, amount: u256) -> bool;
    fn approve(ref self: T, spender: starknet::ContractAddress, amount: u256) -> bool;
    fn balance_of(self: @T, account: starknet::ContractAddress) -> u256;
    fn allowance(self: @T, owner: starknet::ContractAddress, spender: starknet::ContractAddress) -> u256;
}

#[starknet::contract]
pub mod MockToken {
    use starknet::storage::{Map, StorageMapReadAccess, StorageMapWriteAccess};
    use starknet::{ContractAddress, get_caller_address};

    #[storage]
    struct Storage {
        balances: Map<ContractAddress, u256>,
        allowances: Map<(ContractAddress, ContractAddress), u256>,
    }

    #[abi(embed_v0)]
    impl MockTokenImpl of super::IMockToken<ContractState> {
        fn mint(ref self: ContractState, to: ContractAddress, amount: u256) {
            self.balances.write(to, self.balances.read(to) + amount);
        }
        fn transfer(ref self: ContractState, recipient: ContractAddress, amount: u256) -> bool {
            let from = get_caller_address();
            self.balances.write(from, self.balances.read(from) - amount);
            self.balances.write(recipient, self.balances.read(recipient) + amount);
            true
        }
        fn approve(ref self: ContractState, spender: ContractAddress, amount: u256) -> bool {
            self.allowances.write((get_caller_address(), spender), amount);
            true
        }
        fn balance_of(self: @ContractState, account: ContractAddress) -> u256 {
            self.balances.read(account)
        }
        fn allowance(self: @ContractState, owner: ContractAddress, spender: ContractAddress) -> u256 {
            self.allowances.read((owner, spender))
        }
    }
}
